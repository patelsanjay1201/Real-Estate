import { HttpException, Injectable, Logger } from '@nestjs/common';
import { LeadSource, ProjectStatus, Qualification, type PermissionKey } from '@reos/db';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { TenantContext } from '../../common/tenant-context';
import type { ToolSpec } from '../../infrastructure/llm/llm';
import { AnalyticsQuery } from '../analytics/analytics.dto';
import { AnalyticsService } from '../analytics/analytics.service';
import { ProjectQuery } from '../inventory/inventory.dto';
import { ProjectsService } from '../inventory/projects.service';
import { LeadQuery } from '../leads/leads.dto';
import { LeadsService, type LeadRow } from '../leads/leads.service';
import { TaskQuery } from '../tasks/tasks.dto';
import { TasksService } from '../tasks/tasks.service';
import { money, present, when } from './present';

/** At most this many rows from a list tool, so answers stay short and the model's context small. */
export const TOOL_ROWS = 20;
/** A tool result sent to the model is cut at this many characters. */
export const MAX_RESULT = 12_000;
const UUID = { type: 'string', description: 'An id returned by another tool' };

/** What the model may call. Each runs the same service, permission check and data scope as the REST API. */
interface Tool extends ToolSpec {
  permissions: PermissionKey[];
  /** The DTO the REST endpoint validates with, so the model's arguments pass the same checks. */
  dto?: new () => object;
  run(ctx: TenantContext, args: Record<string, unknown>, org: OrgSettings): Promise<unknown>;
}

export interface ToolOutcome {
  name: string;
  arguments: unknown;
  ok: boolean;
  /** Arguments left out before the call: unknown names, and blanks such as "null" that small models send. */
  ignored?: string[];
  /** What the model was given: the result, or an error it can explain. */
  result: unknown;
}

/** The organization's timezone and currency, read once per question. */
export interface OrgSettings {
  timeZone: string;
  currency: string;
}

const ARG_ERROR = (message: string) => ({ error: 'INVALID_ARGUMENTS', message });

@Injectable()
export class AssistantTools {
  private readonly logger = new Logger('AssistantTools');
  private readonly tools: Tool[];

  constructor(leads: LeadsService, tasks: TasksService, projects: ProjectsService, analytics: AnalyticsService) {
    const lead = (l: LeadRow, { timeZone: tz, currency }: OrgSettings) => ({
      id: l.id,
      name: l.contact.fullName,
      stage: l.stage.name,
      status: l.stage.category.toLowerCase(),
      owner: l.owner?.user.fullName ?? 'Unassigned',
      project: l.project?.name ?? null,
      source: l.source,
      campaign: l.campaign,
      qualification: l.qualification,
      score: l.score,
      budgetFrom: l.budgetMinMinor !== null ? money(currency, l.budgetMinMinor) : null,
      budgetUpTo: l.budgetMaxMinor !== null ? money(currency, l.budgetMaxMinor) : null,
      nextFollowUp: when(tz, l.nextFollowUpAt),
      lastInteraction: when(tz, l.lastInteractionAt),
      cameIn: when(tz, l.createdAt),
    });

    this.tools = [
      {
        name: 'find_leads',
        description:
          'List leads the user may see, newest first, with stage, owner, project, source, budget and next follow-up. ' +
          `Returns at most ${TOOL_ROWS}; "more" says whether there are others. For counts over a period use analytics_overview.`,
        permissions: ['lead:read'],
        dto: LeadQuery,
        parameters: {
          type: 'object',
          properties: {
            q: { type: 'string', description: 'Name, phone or email contains' },
            stage: { type: 'string', description: 'A pipeline stage key, as listed in the instructions' },
            status: { type: 'string', enum: ['open', 'won', 'lost', 'all'], description: 'Default open' },
            source: { type: 'string', enum: Object.values(LeadSource) },
            qualification: { type: 'string', enum: Object.values(Qualification) },
            owner: { type: 'string', description: '"me" for the user\'s own leads, "none" for unassigned' },
            projectId: UUID,
            followUpDue: { type: 'boolean', description: 'Only leads whose follow-up is due now or overdue' },
            responseOverdue: { type: 'boolean', description: 'Only open leads not called before their first-response deadline' },
            limit: { type: 'integer', minimum: 1, maximum: TOOL_ROWS },
          },
        },
        run: async (ctx, args, org) => {
          const r = await leads.list(ctx, args as unknown as LeadQuery);
          return { count: r.data.length, more: r.page.hasMore, leads: r.data.map((l) => lead(l, org)) };
        },
      },
      {
        name: 'get_lead',
        description: "One lead's details, other inquiries from the same person, and its latest calls, messages and notes.",
        permissions: ['lead:read'],
        parameters: { type: 'object', required: ['leadId'], properties: { leadId: UUID } },
        run: async (ctx, args, org) => {
          const tz = org.timeZone;
          const id = args.leadId;
          if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return ARG_ERROR('leadId must be an id from find_leads');
          const [detail, acts] = await Promise.all([leads.get(ctx, id), leads.activities(ctx, id, undefined, 8, 'conversation')]);
          return {
            lead: { ...lead(detail.lead, org), requirements: detail.lead.requirements, city: detail.lead.contact.city },
            otherInquiries: detail.others.map((o) => lead(o, org)),
            otherInquiryCount: detail.others.length,
            recentConversation: acts.data.map((a) => ({
              at: when(tz, a.createdAt),
              type: a.type,
              by: a.actorName,
              text: a.body ? a.body.replace(/\s+/g, ' ').slice(0, 400) : null,
            })),
          };
        },
      },
      {
        name: 'list_tasks',
        description: `Open tasks (calls, follow-ups, visits), earliest due first, at most ${TOOL_ROWS}.`,
        permissions: ['task:read'],
        dto: TaskQuery,
        parameters: {
          type: 'object',
          properties: {
            due: { type: 'string', enum: ['overdue', 'today', 'upcoming', 'any'] },
            assignee: { type: 'string', enum: ['me', 'all'], description: '"me" (default) or "all" the user may see' },
            limit: { type: 'integer', minimum: 1, maximum: TOOL_ROWS },
          },
        },
        run: async (ctx, args, { timeZone: tz }) => {
          const r = await tasks.list(ctx, { ...(args as unknown as TaskQuery), status: 'open' });
          return {
            count: r.data.length,
            tasks: r.data.map((t) => ({
              title: t.title,
              type: t.type,
              priority: t.priority,
              due: when(tz, t.dueAt),
              assignee: t.assignee.user.fullName,
              lead: t.lead ? { id: t.lead.id, name: t.lead.contact.fullName, stage: t.lead.stage.name } : null,
            })),
            more: r.page.hasMore,
          };
        },
      },
      {
        name: 'list_projects',
        description: 'Projects with their status, city and id.',
        permissions: ['project:read'],
        dto: ProjectQuery,
        parameters: {
          type: 'object',
          properties: {
            q: { type: 'string', description: 'Name contains' },
            status: { type: 'string', enum: Object.values(ProjectStatus) },
          },
        },
        run: async (ctx, args) => {
          const r = await projects.list(ctx, { ...(args as unknown as ProjectQuery), limit: TOOL_ROWS });
          return {
            count: r.data.length,
            projects: r.data.map((p) => ({ id: p.id, name: p.name, status: p.status, city: p.city })),
            more: r.page.hasMore,
          };
        },
      },
      {
        name: 'project_inventory',
        description:
          "A project's units counted by status (AVAILABLE, HELD, BLOCKED, BOOKED and so on), overall and by unit type, and how many have no list price.",
        permissions: ['project:read', 'unit:read'],
        parameters: { type: 'object', required: ['projectId'], properties: { projectId: UUID } },
        run: async (ctx, args) => {
          const id = args.projectId;
          if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return ARG_ERROR('projectId must be an id from list_projects');
          return projects.summary(ctx, id);
        },
      },
      {
        name: 'analytics_overview',
        description:
          'Sales and marketing report for a period. Use it for questions like "how many leads came in this month and from which sources". ' +
          'It returns: the lead funnel (how many leads came in, contacted, qualified, visited, booked), leads by source and by campaign, ' +
          "first response times, open pipeline by stage, bookings and their value, site visits, collections (when the user can see payments) and each owner's numbers. " +
          'Give only from and to (and projectId to limit it to one project).',
        permissions: ['analytics:read'],
        dto: AnalyticsQuery,
        parameters: {
          type: 'object',
          required: ['from', 'to'],
          properties: {
            from: { type: 'string', description: 'First day, YYYY-MM-DD' },
            to: { type: 'string', description: 'Last day (included), YYYY-MM-DD' },
            projectId: UUID,
          },
        },
        run: (ctx, args) => analytics.overview(ctx, args as unknown as AnalyticsQuery),
      },
    ];
  }

  /** The tools this member holds every permission for. The others are never offered. */
  available(ctx: TenantContext): ToolSpec[] {
    return this.tools
      .filter((t) => t.permissions.every((p) => ctx.permissions.has(p)))
      .map(({ name, description, parameters }) => ({ name, description, parameters }));
  }

  /** Runs one call from the model. Never throws: a refusal or error goes back to the model as a result. */
  async call(ctx: TenantContext, name: string, rawArgs: unknown, org: OrgSettings): Promise<ToolOutcome> {
    const done = (ok: boolean, result: unknown): ToolOutcome => ({ name, arguments: rawArgs, ok, result });
    const tool = this.tools.find((t) => t.name === name);
    // Checked again here: a model can name a tool it was not offered.
    if (!tool || !tool.permissions.every((p) => ctx.permissions.has(p)))
      return done(false, { error: 'UNKNOWN_TOOL', message: `There is no tool called ${name || '(blank)'}` });
    if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return done(false, ARG_ERROR('Arguments must be an object'));
    const allowed = Object.keys((tool.parameters.properties as Record<string, unknown> | undefined) ?? {});
    // Small local models add arguments that do not exist and send "null" or "" for ones they mean to
    // leave out. Those are dropped (and the model is told), rather than failing the whole call; what
    // is left is checked as strictly as the REST API.
    const args: Record<string, unknown> = {};
    const ignored: string[] = [];
    for (const [k, v] of Object.entries(rawArgs as Record<string, unknown>)) {
      if (!allowed.includes(k) || isBlank(v)) ignored.push(k);
      else args[k] = v;
    }
    if (ignored.length) this.logger.log(`Tool ${name}: ignored arguments ${ignored.join(', ')}`);
    const finish = (ok: boolean, result: unknown): ToolOutcome => {
      const out = done(ok, ignored.length && result && typeof result === 'object' ? { ...result, ignoredArguments: ignored } : result);
      return ignored.length ? { ...out, ignored } : out;
    };
    let input: Record<string, unknown> = args;
    if (tool.dto) {
      const dto = plainToInstance(tool.dto, allowed.includes('limit') ? { limit: TOOL_ROWS, ...args } : args);
      const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
      if (errors.length)
        return finish(false, ARG_ERROR(errors.flatMap((e) => Object.values(e.constraints ?? {})).join('; ') || 'Invalid arguments'));
      input = dto as Record<string, unknown>;
      if (typeof input.limit === 'number') input.limit = Math.min(input.limit, TOOL_ROWS);
    }
    try {
      return finish(true, present(await tool.run(ctx, input, org), org.timeZone));
    } catch (e) {
      if (e instanceof HttpException) {
        const body = e.getResponse() as { code?: string; message?: unknown };
        const status = e.getStatus();
        // Another organization's or an out-of-scope record looks the same as a missing one.
        return finish(false, {
          error: status === 404 ? 'NOT_FOUND' : (body.code ?? `HTTP_${status}`),
          message: typeof body.message === 'string' ? body.message : 'The request was refused',
        });
      }
      throw e;
    }
  }
}

/** null, "", "null", "none" and "undefined" (any case): what small models send for "not given". */
function isBlank(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  return typeof v === 'string' && ['', 'null', 'none', 'undefined', 'nil'].includes(v.trim().toLowerCase());
}

/** The result as the model sees it: JSON, cut short when very long. */
export function resultText(result: unknown): string {
  const text = JSON.stringify(result);
  return text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)} …(cut short)` : text;
}
