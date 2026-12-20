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
import {
  count,
  day,
  labelOf,
  num,
  PRIORITY_LABELS,
  PROJECT_STATUS_LABELS,
  QUALIFICATION_LABELS,
  SOURCE_LABELS,
  TASK_TYPE_LABELS,
  UNIT_STATUS_LABELS,
  ACTIVITY_LABELS,
} from './labels';
import { money, present, when } from './present';

/** At most this many rows from a list tool, so answers stay short and the model's context small. */
export const TOOL_ROWS = 20;
/** A tool result sent to the model is cut at this many characters. */
export const MAX_RESULT = 12_000;
const PROJECT = { type: 'string', description: "The project's id from list_projects, or its name" };
const LEAD = { type: 'string', description: "The lead's id from find_leads, or the person's name" };
const IS_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Names compared the way people type them: case, extra spaces and punctuation ignored. */
const norm = (v: string) =>
  v
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export const PERIODS = ['today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month', 'this_year'] as const;
export type Period = (typeof PERIODS)[number];

/** First and last day (YYYY-MM-DD, both included) of a named period in the organization's timezone. Weeks start on Monday. */
export function periodRange(period: Period, timeZone: string, now = new Date()): { from: string; to: string } {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const d = new Date(`${ymd}T00:00:00Z`);
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  const add = (x: Date, days: number) => new Date(x.getTime() + days * 86_400_000);
  const monday = add(d, -((d.getUTCDay() + 6) % 7));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  switch (period) {
    case 'today':
      return { from: iso(d), to: iso(d) };
    case 'yesterday':
      return { from: iso(add(d, -1)), to: iso(add(d, -1)) };
    case 'this_week':
      return { from: iso(monday), to: iso(d) };
    case 'last_week':
      return { from: iso(add(monday, -7)), to: iso(add(monday, -1)) };
    case 'this_month':
      return { from: iso(new Date(Date.UTC(y, m, 1))), to: iso(d) };
    case 'last_month':
      return { from: iso(new Date(Date.UTC(y, m - 1, 1))), to: iso(new Date(Date.UTC(y, m, 0))) };
    case 'this_year':
      return { from: iso(new Date(Date.UTC(y, 0, 1))), to: iso(d) };
  }
}

/** What the model may call. Each runs the same service, permission check and data scope as the REST API. */
interface Tool extends ToolSpec {
  permissions: PermissionKey[];
  /** The DTO the REST endpoint validates with, so the model's arguments pass the same checks. */
  dto?: new () => object;
  /** Turns friendly arguments (a period name) into the ones the DTO expects, before validation. */
  prepare?(args: Record<string, unknown>, org: OrgSettings): Record<string, unknown>;
  run(ctx: TenantContext, args: Record<string, unknown>, org: OrgSettings): Promise<unknown>;
}

export interface ToolOutcome {
  name: string;
  arguments: unknown;
  ok: boolean;
  /** Arguments left out before the call: unknown names, and blanks such as "null" that small models send. */
  ignored?: string[];
  /** The counts this result states, for checking the numbers an answer claims (see verify.ts). */
  counts?: Count[];
  /** What the model was given: the result, or an error it can explain. */
  result: unknown;
}

/**
 * A count a tool result states: "10 leads" (no label: the total) or "3 leads" labelled "Website".
 * An answer's "N leads" must match a total, or a labelled count whose label is in the same sentence.
 */
export interface Count {
  noun: 'leads' | 'tasks' | 'projects' | 'units' | 'towers';
  n: number;
  label?: string;
}

/** What a tool returns: the data, a one-line summary in plain words, and the counts it states. */
interface Result {
  summary: string;
  counts?: Count[];
  [key: string]: unknown;
}

const list = (items: string[], max = 10) =>
  items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} and ${items.length - max} more`;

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

  constructor(
    private readonly leads: LeadsService,
    tasks: TasksService,
    private readonly projects: ProjectsService,
    analytics: AnalyticsService,
  ) {
    const lead = (l: LeadRow, { timeZone: tz, currency }: OrgSettings) => ({
      id: l.id,
      name: l.contact.fullName,
      stage: l.stage.name,
      status: l.stage.category.toLowerCase(),
      owner: l.owner?.user.fullName ?? 'Unassigned',
      project: l.project?.name ?? null,
      source: labelOf(SOURCE_LABELS, l.source),
      campaign: l.campaign,
      qualification: labelOf(QUALIFICATION_LABELS, l.qualification),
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
            projectId: PROJECT,
            followUpDue: { type: 'boolean', description: 'Only leads whose follow-up is due now or overdue' },
            responseOverdue: { type: 'boolean', description: 'Only open leads not called before their first-response deadline' },
            limit: { type: 'integer', minimum: 1, maximum: TOOL_ROWS },
          },
        },
        run: async (ctx, args, org) => {
          const r = await leads.list(ctx, args as unknown as LeadQuery);
          const rows = r.data.map((l) => lead(l, org));
          const head = r.page.hasMore
            ? `More than ${count(rows.length, 'lead')} match (showing the first ${rows.length})`
            : count(rows.length, 'lead');
          return {
            summary: rows.length
              ? `${head}: ${list(rows.map((l) => `${l.name} (${l.stage}, ${l.source}, owner ${l.owner})`))}.`
              : 'No leads match.',
            counts: r.page.hasMore ? [] : [{ noun: 'leads', n: rows.length }],
            count: rows.length,
            more: r.page.hasMore,
            leads: rows,
          } satisfies Result;
        },
      },
      {
        name: 'get_lead',
        description: "One lead's details, other inquiries from the same person, and its latest calls, messages and notes.",
        permissions: ['lead:read'],
        parameters: { type: 'object', required: ['leadId'], properties: { leadId: LEAD } },
        run: async (ctx, args, org) => {
          const tz = org.timeZone;
          const id = args.leadId;
          if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return ARG_ERROR('leadId must be an id from find_leads');
          const [detail, acts] = await Promise.all([leads.get(ctx, id), leads.activities(ctx, id, undefined, 8, 'conversation')]);
          const l = lead(detail.lead, org);
          return {
            summary:
              `${l.name}: ${l.stage}, from ${l.source}, owner ${l.owner}` +
              `${l.project ? `, interested in ${l.project}` : ''}${l.nextFollowUp ? `, next follow-up ${l.nextFollowUp}` : ''}.` +
              (detail.others.length ? ` ${count(detail.others.length, 'other inquiry', 'other inquiries')} from the same person.` : ''),
            lead: { ...l, requirements: detail.lead.requirements, city: detail.lead.contact.city },
            otherInquiries: detail.others.map((o) => lead(o, org)),
            otherInquiryCount: detail.others.length,
            recentConversation: acts.data.map((a) => ({
              at: when(tz, a.createdAt),
              type: labelOf(ACTIVITY_LABELS, a.type),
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
          const head = r.page.hasMore ? `More than ${count(r.data.length, 'open task')}` : count(r.data.length, 'open task');
          return {
            summary: r.data.length
              ? `${head}: ${list(r.data.map((t) => `${t.title} (due ${when(tz, t.dueAt)}, ${t.assignee.user.fullName})`))}.`
              : 'No open tasks match.',
            counts: r.page.hasMore ? [] : [{ noun: 'tasks', n: r.data.length }],
            count: r.data.length,
            tasks: r.data.map((t) => ({
              title: t.title,
              type: labelOf(TASK_TYPE_LABELS, t.type),
              priority: labelOf(PRIORITY_LABELS, t.priority),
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
          const rows = r.data.map((p) => ({ id: p.id, name: p.name, status: labelOf(PROJECT_STATUS_LABELS, p.status), city: p.city }));
          const head = r.page.hasMore ? `More than ${count(rows.length, 'project')}` : count(rows.length, 'project');
          return {
            summary: rows.length
              ? `${head}: ${list(rows.map((p) => `${p.name} (${[p.city, p.status].filter(Boolean).join(', ')})`))}.`
              : 'No projects match.',
            counts: r.page.hasMore ? [] : [{ noun: 'projects', n: rows.length }],
            count: rows.length,
            projects: rows,
            more: r.page.hasMore,
          } satisfies Result;
        },
      },
      {
        name: 'project_inventory',
        description:
          "A project's towers and units: how many towers and units, units per tower, units counted by status " +
          '(available, held, blocked, booked and so on) overall and by unit type, and how many have no list price.',
        permissions: ['project:read', 'unit:read'],
        parameters: { type: 'object', required: ['projectId'], properties: { projectId: PROJECT } },
        run: async (ctx, args) => {
          const id = args.projectId;
          if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return ARG_ERROR('projectId must be an id from list_projects');
          const [project, units] = await Promise.all([projects.get(ctx, id), projects.summary(ctx, id)]);
          const byStatus = Object.entries(units.byStatus).map(([code, n]) => ({ status: labelOf(UNIT_STATUS_LABELS, code)!, units: n }));
          const towers = units.towers.map((t) => ({ name: t.name, floors: t.floors, units: t.units }));
          return {
            summary:
              `${project.name} has ${count(towers.length, 'tower')}` +
              (towers.length ? ` (${towers.map((t) => `${t.name} ${count(t.units, 'unit')}`).join(', ')})` : '') +
              ` and ${count(units.total, 'unit')} in all` +
              (byStatus.length ? `: ${byStatus.map((b) => `${b.status} ${num(b.units)}`).join(', ')}` : '') +
              `.${units.unpriced ? ` ${count(units.unpriced, 'unit')} ${units.unpriced === 1 ? 'has' : 'have'} no list price yet.` : ''}`,
            counts: [
              { noun: 'towers', n: towers.length },
              { noun: 'units', n: units.total },
              ...byStatus.map((b) => ({ noun: 'units' as const, n: b.units, label: b.status })),
              ...towers.map((t) => ({ noun: 'units' as const, n: t.units, label: t.name })),
            ],
            project: project.name,
            towerCount: towers.length,
            towers,
            unitsWithoutTower: units.unitsWithoutTower,
            total: units.total,
            unpriced: units.unpriced,
            byStatus,
            byUnitType: units.byUnitType.map((t) => ({
              name: t.name,
              byStatus: Object.entries(t.byStatus).map(([code, n]) => ({ status: labelOf(UNIT_STATUS_LABELS, code), units: n })),
            })),
          } satisfies Result;
        },
      },
      {
        name: 'analytics_overview',
        description:
          'Sales and marketing report for a period. Use it for questions like "how many leads came in this month and from which sources". ' +
          'It returns: the lead funnel (how many leads came in, contacted, qualified, visited, booked), leads by source and by campaign (each person counted once, so they add up to the leads that came in; ' +
          'inquiries merged into another lead are listed separately as merged), ' +
          "first response times, open pipeline by stage, bookings and their value, site visits, collections (when the user can see payments) and each owner's numbers. " +
          'Give only from and to (and projectId to limit it to one project).',
        permissions: ['analytics:read'],
        dto: AnalyticsQuery,
        parameters: {
          type: 'object',
          properties: {
            period: { type: 'string', enum: [...PERIODS], description: 'The simplest way to choose dates' },
            from: { type: 'string', description: 'First day, YYYY-MM-DD (instead of period)' },
            to: { type: 'string', description: 'Last day (included), YYYY-MM-DD' },
            projectId: PROJECT,
          },
        },
        prepare: (args, org) => {
          const { period, ...rest } = args;
          // A period wins over half-filled dates; with neither, the report covers this month.
          if (typeof period === 'string' && (PERIODS as readonly string[]).includes(period))
            return { ...rest, ...periodRange(period as Period, org.timeZone) };
          if (period !== undefined) return { ...rest, from: typeof period === 'string' ? period : JSON.stringify(period) }; // let validation explain
          if (!rest.from && !rest.to) return { ...rest, ...periodRange('this_month', org.timeZone) };
          return rest;
        },
        run: async (ctx, args) => {
          const q = args as unknown as AnalyticsQuery;
          const r = await analytics.overview(ctx, q);
          const sources = r.sources.map((x) => ({ ...x, source: labelOf(SOURCE_LABELS, x.source)! }));
          const counted = sources.filter((x) => x.leads > 0);
          const mergedFrom = sources.filter((x) => x.merged > 0);
          const merged = mergedFrom.reduce((n, x) => n + x.merged, 0);
          const f = r.funnel;
          const open = r.pipeline.filter((p) => p.leads > 0);
          return {
            summary:
              `${count(f.created, 'lead')} came in from ${day(q.from)} to ${day(q.to)}.` +
              (counted.length ? ` By source: ${counted.map((x) => `${x.source} ${num(x.leads)}`).join(', ')}.` : '') +
              // Merged inquiries are not more leads: the person is already counted under the lead they were merged into.
              (merged
                ? ` Besides these, ${count(merged, 'inquiry', 'inquiries')} merged into another lead (not counted again): ` +
                  `${mergedFrom.map((x) => `${x.source} ${num(x.merged)}`).join(', ')}.`
                : '') +
              ` Of these, ${num(f.contacted)} were contacted, ${num(f.qualified)} qualified, ${num(f.visitCompleted)} visited a site and ${num(f.booked)} booked.` +
              (open.length ? ` Open leads now, by stage: ${open.map((p) => `${p.name} ${num(p.leads)}`).join(', ')}.` : ''),
            counts: [
              { noun: 'leads', n: f.created },
              ...counted.map((x) => ({ noun: 'leads' as const, n: x.leads, label: x.source })),
              ...(merged ? [{ noun: 'leads' as const, n: merged, label: 'merged' }] : []),
              ...mergedFrom.map((x) => ({ noun: 'leads' as const, n: x.merged, label: x.source })),
              { noun: 'leads', n: f.contacted, label: 'contacted' },
              { noun: 'leads', n: f.qualified, label: 'qualified' },
              { noun: 'leads', n: f.visitCompleted, label: 'visit' },
              { noun: 'leads', n: f.booked, label: 'booked' },
              ...r.pipeline.map((p) => ({ noun: 'leads' as const, n: p.leads, label: p.name })),
            ],
            ...r,
            sources,
          } satisfies Result;
        },
      },
    ];
  }

  /** A project named by the model: one exact (or only) match, else a plain "which one?" or "not found". */
  private async projectByName(ctx: TenantContext, name: string): Promise<Found> {
    if (!ctx.permissions.has('project:read'))
      return { problem: ARG_ERROR('Projects can only be named by id here, because this user cannot see the project list') };
    const want = norm(name);
    if (!want) return { problem: ARG_ERROR('No project name was given') };
    const page = (q?: string, limit = TOOL_ROWS) =>
      this.projects.list(ctx, plainToInstance(ProjectQuery, { ...(q ? { q } : {}), limit })).then((r) => r.data);
    // The name as typed first; if that finds nothing ("skyline  residency", "Skyline-Residency"),
    // the names are compared with case, spacing and punctuation ignored.
    let all = await page(name.trim().replace(/\s+/g, ' ').slice(0, 100));
    if (!all.length) all = (await page(undefined, 100)).filter((p) => norm(p.name).includes(want));
    const exact = all.filter((p) => norm(p.name) === want);
    const pick = exact.length ? exact : all;
    if (pick.length === 1) return { id: pick[0].id };
    if (pick.length > 1)
      return {
        problem: {
          error: 'WHICH_ONE',
          message: `More than one project matches "${name.trim()}": ${list(pick.map((p) => (p.city ? `${p.name} (${p.city})` : p.name)))}. Ask the user which one.`,
          matches: pick.map((p) => ({ id: p.id, name: p.name, city: p.city })),
        },
      };
    const known = (await page()).map((p) => p.name);
    return {
      problem: {
        error: 'NOT_FOUND',
        message:
          `There is no project called "${name.trim()}".` +
          (known.length ? ` The projects are: ${list(known)}.` : ' There are no projects yet.'),
      },
    };
  }

  /** A lead named by the model (the person's name, phone or email), in the user's data scope. */
  private async leadByName(ctx: TenantContext, name: string, org: OrgSettings): Promise<Found> {
    const want = norm(name);
    if (!want) return { problem: ARG_ERROR('No lead name was given') };
    const r = await this.leads.list(ctx, plainToInstance(LeadQuery, { q: name.trim().slice(0, 100), status: 'all', limit: TOOL_ROWS }));
    const exact = r.data.filter((l) => norm(l.contact.fullName) === want);
    const pick = exact.length ? exact : r.data;
    if (pick.length === 1) return { id: pick[0].id };
    if (pick.length > 1)
      return {
        problem: {
          error: 'WHICH_ONE',
          message:
            `More than one lead matches "${name.trim()}": ` +
            `${list(pick.map((l) => `${l.contact.fullName} (${l.stage.name}, came in ${when(org.timeZone, l.createdAt)})`))}. Ask the user which one.`,
          matches: pick.map((l) => ({ id: l.id, name: l.contact.fullName, stage: l.stage.name, cameIn: when(org.timeZone, l.createdAt) })),
        },
      };
    return { problem: { error: 'NOT_FOUND', message: `No lead called "${name.trim()}" was found among the leads this user can see.` } };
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
    // Small models pass "Skyline Residency" where an id belongs. A name is looked up the way the
    // REST list endpoints would (same permission and data scope); one match is used, otherwise the
    // model is told plainly which ones match, or that none do, so it can ask the user.
    for (const key of ['projectId', 'leadId'] as const) {
      const v = args[key];
      if (typeof v !== 'string' || IS_ID.test(v.trim())) continue;
      const found = key === 'projectId' ? await this.projectByName(ctx, v) : await this.leadByName(ctx, v, org);
      if ('problem' in found) return finish(false, found.problem);
      args[key] = found.id;
    }
    let input: Record<string, unknown> = tool.prepare ? tool.prepare(args, org) : args;
    if (tool.dto) {
      const dto = plainToInstance(tool.dto, allowed.includes('limit') ? { limit: TOOL_ROWS, ...input } : input);
      const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
      if (errors.length)
        return finish(false, ARG_ERROR(errors.flatMap((e) => Object.values(e.constraints ?? {})).join('; ') || 'Invalid arguments'));
      input = dto as Record<string, unknown>;
      if (typeof input.limit === 'number') input.limit = Math.min(input.limit, TOOL_ROWS);
    }
    try {
      const raw = (await tool.run(ctx, input, org)) as Partial<Result> | null;
      const counts = raw && typeof raw === 'object' && Array.isArray(raw.counts) ? raw.counts : undefined;
      if (counts) delete raw!.counts;
      const out = finish(true, present(raw, org.timeZone));
      return counts ? { ...out, counts } : out;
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

type Found = { id: string } | { problem: { error: string; message: string; matches?: unknown[] } };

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
