import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@reos/db';
import { businessRule, notFound } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { LlmError, LlmFactory } from '../../infrastructure/llm/llm';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { leadScopeWhere } from '../leads/lead-scope';
import { QUALIFICATION_SCHEMA, QUALIFICATION_SYSTEM, validateQualification } from './qualification';

const CONTEXT_TYPES = ['CREATED', 'NOTE', 'CALL_LOGGED', 'REPEAT_INQUIRY', 'MESSAGE_RECEIVED', 'MESSAGE_SENT', 'AI_CALL'] as const;
const MAX_CONTEXT = 6000;

export const SUGGESTION_INCLUDE = {
  requestedBy: { select: { id: true, user: { select: { fullName: true } } } },
  decidedBy: { select: { id: true, user: { select: { fullName: true } } } },
} satisfies Prisma.AiSuggestionInclude;
export type SuggestionRow = Prisma.AiSuggestionGetPayload<{ include: typeof SUGGESTION_INCLUDE }>;

/** Rupees from minor units, with the lakh and crore forms people use, so the model can quote them. */
function rupees(minor: bigint | null): string | null {
  if (minor === null) return null;
  const r = Number(minor / 100n);
  const words = r >= 1e7 ? `${+(r / 1e7).toFixed(2)} crore` : r >= 1e5 ? `${+(r / 1e5).toFixed(2)} lakh` : null;
  return `₹${r.toLocaleString('en-IN')}${words ? ` (${words})` : ''}`;
}

/**
 * AI suggestions (ADR 0016). The model gets the lead's details and recent conversation, without the
 * phone number or email, read here under the member's own data scope. Its answer is validated and
 * stored as a suggestion; nothing on the lead changes until a person accepts it.
 */
@Injectable()
export class AiSuggestionsService {
  private readonly logger = new Logger('AiSuggestions');

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly llms: LlmFactory,
  ) {}

  get llm() {
    return this.llms.llm;
  }

  async suggestQualification(ctx: TenantContext, leadId: string): Promise<SuggestionRow> {
    if (!this.llm.configured) throw businessRule('AI_NOT_CONNECTED', 'No language model is connected on this server');
    const context = await this.db.tenant(ctx, async (tx) => {
      const lead = await this.findLead(tx, ctx, leadId);
      if (lead.mergedIntoId) throw businessRule('LEAD_MERGED', 'This lead was merged into another');
      if (lead.stage.category !== 'OPEN') throw businessRule('LEAD_CLOSED', 'Only open leads can be qualified');
      const acts = await tx.leadActivity.findMany({
        where: { organizationId: ctx.organizationId, leadId, type: { in: [...CONTEXT_TYPES] }, body: { not: null } },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { type: true, body: true, createdAt: true },
      });
      const lines = [
        `Source: ${lead.source}${lead.campaign ? ` (campaign ${lead.campaign})` : ''}`,
        `Stage: ${lead.stage.name}`,
        lead.project ? `Project: ${lead.project.name}` : null,
        lead.preferredUnitType ? `Preferred unit type: ${lead.preferredUnitType.name}` : null,
        lead.bedrooms ? `Bedrooms: ${lead.bedrooms}` : null,
        lead.budgetMinMinor !== null ? `Budget from: ${rupees(lead.budgetMinMinor)}` : null,
        lead.budgetMaxMinor !== null ? `Budget up to: ${rupees(lead.budgetMaxMinor)}` : null,
        lead.contact.city ? `City: ${lead.contact.city}` : null,
        lead.requirements ? `Requirements: ${lead.requirements}` : null,
        `Came in: ${lead.createdAt.toISOString().slice(0, 10)}`,
        '',
        'Recent activity, newest first:',
        ...acts.map((a) => `- ${a.createdAt.toISOString().slice(0, 10)} ${a.type}: ${a.body!.replace(/\s+/g, ' ').slice(0, 600)}`),
      ].filter((l): l is string => l !== null);
      return lines.join('\n').slice(0, MAX_CONTEXT);
    });

    let raw: unknown;
    let failure: string | null = null;
    try {
      raw = await this.llm.json(QUALIFICATION_SYSTEM, `<lead>\n${context}\n</lead>`, QUALIFICATION_SCHEMA);
    } catch (e) {
      if (!(e instanceof LlmError)) throw e;
      failure = e.message;
    }
    // The model could not be reached: nothing is stored; the person can try again.
    if (failure) throw businessRule('AI_UNAVAILABLE', failure);
    const checked = validateQualification(raw, context);
    if (!checked.ok) this.logger.warn(`Qualification for lead ${leadId} was invalid: ${checked.error}`);

    return this.db.tenant(ctx, async (tx) => {
      // One request at a time per lead: the newest replaces any suggestion still waiting.
      await tx.$queryRaw`SELECT id FROM leads WHERE id = ${leadId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      await tx.aiSuggestion.updateMany({
        where: { organizationId: ctx.organizationId, leadId, kind: 'QUALIFICATION', status: 'PENDING' },
        data: { status: 'SUPERSEDED' },
      });
      const row = await tx.aiSuggestion.create({
        data: {
          organizationId: ctx.organizationId,
          leadId,
          kind: 'QUALIFICATION',
          status: checked.ok ? 'PENDING' : 'INVALID',
          output: checked.ok ? (checked.value as unknown as Prisma.InputJsonObject) : { raw: JSON.stringify(raw ?? null).slice(0, 4000) },
          error: checked.ok ? null : checked.error,
          provider: this.llm.provider,
          model: this.llm.model,
          requestedById: ctx.membershipId,
        },
        include: SUGGESTION_INCLUDE,
      });
      await this.audit.record(tx, ctx, {
        action: 'ai_suggestion.created',
        entityType: 'lead',
        entityId: leadId,
        after: { suggestionId: row.id, kind: row.kind, status: row.status, model: `${row.provider}/${row.model}` },
      });
      return row;
    });
  }

  list(ctx: TenantContext, leadId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.findLead(tx, ctx, leadId);
      return tx.aiSuggestion.findMany({
        where: { organizationId: ctx.organizationId, leadId },
        include: SUGGESTION_INCLUDE,
        orderBy: { id: 'desc' },
        take: 20,
      });
    });
  }

  /** A person accepts (applies qualification and score to the lead) or rejects a waiting suggestion. */
  decide(ctx: TenantContext, leadId: string, suggestionId: string, accept: boolean) {
    return this.db.tenant(ctx, async (tx) => {
      await this.findLead(tx, ctx, leadId);
      await tx.$queryRaw`SELECT id FROM leads WHERE id = ${leadId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      const lead = await this.findLead(tx, ctx, leadId);
      const s = await tx.aiSuggestion.findFirst({ where: { id: suggestionId, leadId, organizationId: ctx.organizationId } });
      if (!s) throw notFound('Suggestion');
      if (s.status !== 'PENDING') throw businessRule('NOT_PENDING', 'This suggestion was already decided, replaced, or is not valid');
      const now = new Date();
      if (accept) {
        if (lead.mergedIntoId || lead.stage.category !== 'OPEN') throw businessRule('LEAD_CLOSED', 'Only open leads can be qualified');
        const v = s.output as unknown as { qualification: 'QUALIFIED' | 'UNQUALIFIED' | 'DISQUALIFIED'; score: number };
        await tx.lead.update({
          where: { id: leadId },
          // The score keeps its AI origin, so reports can tell it apart from one a person set.
          data: { qualification: v.qualification, score: v.score, scoreOrigin: 'AI_SUGGESTED', version: { increment: 1 } },
        });
        await tx.leadActivity.create({
          data: {
            organizationId: ctx.organizationId,
            leadId,
            type: 'UPDATED',
            actorId: ctx.membershipId,
            data: { fields: ['qualification', 'score'], aiSuggestionId: s.id, acceptedAiSuggestion: true },
          },
        });
        await this.audit.record(tx, ctx, {
          action: 'lead.ai_suggestion_accepted',
          entityType: 'lead',
          entityId: leadId,
          before: { qualification: lead.qualification, score: lead.score },
          after: { qualification: v.qualification, score: v.score, suggestionId: s.id },
        });
      } else {
        await this.audit.record(tx, ctx, {
          action: 'lead.ai_suggestion_rejected',
          entityType: 'lead',
          entityId: leadId,
          after: { suggestionId: s.id },
        });
      }
      return tx.aiSuggestion.update({
        where: { id: s.id },
        data: { status: accept ? 'ACCEPTED' : 'REJECTED', decidedById: ctx.membershipId, decidedAt: now },
        include: SUGGESTION_INCLUDE,
      });
    });
  }

  private async findLead(tx: Tx, ctx: TenantContext, leadId: string) {
    const scope = await leadScopeWhere(tx, ctx);
    const lead = await tx.lead.findFirst({
      where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, scope] },
      include: {
        stage: { select: { name: true, category: true } },
        project: { select: { name: true } },
        preferredUnitType: { select: { name: true } },
        contact: { select: { city: true } },
      },
    });
    if (!lead) throw notFound('Lead');
    return lead;
  }
}
