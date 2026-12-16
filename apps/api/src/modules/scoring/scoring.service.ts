import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@reos/db';
import { businessRule, notFound } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { leadScopeWhere } from '../leads/lead-scope';
import { auc, explain, features, predict, split, train, type LeadFacts, type Weights } from './model';

/** A booking counts if it is approved within this many days of the lead coming in. */
export const HORIZON_DAYS = 90;
/** Features come from a lead's first this-many days only, for training and scoring alike. */
export const WINDOW_DAYS = 7;
/** Leads older than this are not used for training. */
const LOOKBACK_DAYS = 730;
/** The least history a model is trained on. */
export const MIN_LEADS = 50;
export const MIN_BOOKINGS = 5;
/** Below this holdout AUC the model is flagged as weak. */
export const WEAK_AUC = 0.6;
const DAY = 86_400_000;

const TOUCH_TYPES = ['CALL_LOGGED', 'AI_CALL', 'MESSAGE_RECEIVED', 'MESSAGE_SENT'];

interface FactRow {
  id: string;
  created_at: Date;
  source: string;
  campaign: string | null;
  project_id: string | null;
  budget: boolean;
  bedrooms: number | null;
  unit_type: string | null;
  requirements: string | null;
  response_minutes: number | null;
  touches: bigint;
  inbound: bigint;
  repeat_inquiry: boolean;
  visit_scheduled: boolean;
  booked_at: Date | null;
}

export interface ModelMetrics {
  trainingLeads: number;
  bookings: number;
  baseRate: number;
  holdoutLeads: number;
  holdoutBookings: number;
  auc: number | null;
  weak: boolean;
  features: number;
}

const toFacts = (r: FactRow): LeadFacts => ({
  source: r.source,
  hasCampaign: !!r.campaign,
  hasProject: !!r.project_id,
  hasBudget: r.budget,
  hasBedrooms: r.bedrooms !== null,
  hasUnitType: !!r.unit_type,
  hasRequirements: !!r.requirements?.trim(),
  responseMinutes: r.response_minutes === null ? null : Number(r.response_minutes),
  touches: Number(r.touches),
  inbound: Number(r.inbound),
  repeatInquiry: r.repeat_inquiry,
  visitScheduled: r.visit_scheduled,
});

/**
 * Predictive lead scoring (ADR 0026). Trains a small logistic regression on the organization's own past
 * leads, keeps one active model, and stores each open lead's likelihood of booking as an AI suggestion
 * beside (never in) the lead's own score.
 */
@Injectable()
export class ScoringService {
  private readonly logger = new Logger('LeadScoring');

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Facts for leads matching `where` (SQL over leads `l`), each from its own first WINDOW_DAYS days. */
  private facts(tx: Tx, organizationId: string, where: Prisma.Sql): Promise<FactRow[]> {
    const window = Prisma.sql`l.created_at + make_interval(days => ${WINDOW_DAYS}::int)`;
    return tx.$queryRaw<FactRow[]>`
      SELECT l.id, l.created_at, l.source::text AS source, l.campaign, l.project_id,
        (l.budget_max_minor IS NOT NULL OR l.budget_min_minor IS NOT NULL) AS budget,
        l.bedrooms, l.preferred_unit_type_id AS unit_type, l.requirements,
        CASE WHEN l.responded_at < ${window} THEN floor(extract(epoch FROM l.responded_at - l.created_at) / 60)::int END AS response_minutes,
        (SELECT count(*) FROM lead_activities a WHERE a.organization_id = l.organization_id AND a.lead_id = l.id
           AND a.type::text = ANY(${TOUCH_TYPES}) AND a.created_at < ${window}) AS touches,
        (SELECT count(*) FROM lead_activities a WHERE a.organization_id = l.organization_id AND a.lead_id = l.id
           AND a.type::text = 'MESSAGE_RECEIVED' AND a.created_at < ${window}) AS inbound,
        EXISTS (SELECT 1 FROM lead_activities a WHERE a.organization_id = l.organization_id AND a.lead_id = l.id
           AND a.type::text = 'REPEAT_INQUIRY' AND a.created_at < ${window}) AS repeat_inquiry,
        EXISTS (SELECT 1 FROM site_visits v WHERE v.organization_id = l.organization_id AND v.lead_id = l.id
           AND v.created_at < ${window}) AS visit_scheduled,
        (SELECT min(b.decided_at) FROM bookings b WHERE b.organization_id = l.organization_id AND b.lead_id = l.id
           AND b.decided_at IS NOT NULL AND b.status::text IN ('CONFIRMED', 'CANCELLED')) AS booked_at
      FROM leads l
      WHERE l.organization_id = ${organizationId}::uuid AND l.merged_into_id IS NULL AND ${where}
      ORDER BY l.id`;
  }

  /** Trains a new model on leads whose outcome is known, makes it the active one and scores open leads. */
  async train(ctx: TenantContext, now = new Date()) {
    const model = await this.db.tenant(ctx, async (tx) => {
      // One training at a time per organization: the second waits, then trains on the same data.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('lead-scoring'), hashtext(${ctx.organizationId}))`;
      const known = new Date(now.getTime() - HORIZON_DAYS * DAY);
      const oldest = new Date(now.getTime() - LOOKBACK_DAYS * DAY);
      const rows = await this.facts(tx, ctx.organizationId, Prisma.sql`l.created_at <= ${known} AND l.created_at >= ${oldest}`);
      const labelled = rows.map((r) => ({
        id: r.id,
        features: features(toFacts(r)),
        booked: r.booked_at !== null && r.booked_at.getTime() <= r.created_at.getTime() + HORIZON_DAYS * DAY,
      }));
      const bookings = labelled.filter((r) => r.booked).length;
      if (labelled.length < MIN_LEADS || bookings < MIN_BOOKINGS)
        throw businessRule(
          'NOT_ENOUGH_HISTORY',
          `Training needs at least ${MIN_LEADS} leads that came in ${HORIZON_DAYS} or more days ago, with at least ${MIN_BOOKINGS} bookings among them. Found ${labelled.length} leads and ${bookings} bookings.`,
        );

      // Measure on leads held back from training, then train the saved model on all of them.
      const { fit, hold } = split(labelled);
      const trial = train(fit);
      const score = auc(hold.map((r) => ({ p: predict(trial, r.features), booked: r.booked })));
      const weights = train(labelled);
      const baseRate = bookings / labelled.length;
      const metrics: ModelMetrics = {
        trainingLeads: labelled.length,
        bookings,
        baseRate: Math.round(baseRate * 10000) / 10000,
        holdoutLeads: hold.length,
        holdoutBookings: hold.filter((r) => r.booked).length,
        auc: score,
        weak: score === null || score < WEAK_AUC,
        features: Object.keys(weights.coefficients).length,
      };

      const last = await tx.leadScoreModel.findFirst({
        where: { organizationId: ctx.organizationId },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      await tx.leadScoreModel.updateMany({
        where: { organizationId: ctx.organizationId, status: 'ACTIVE' },
        data: { status: 'RETIRED', retiredAt: now },
      });
      const created = await tx.leadScoreModel.create({
        data: {
          organizationId: ctx.organizationId,
          version: (last?.version ?? 0) + 1,
          status: 'ACTIVE',
          weights: weights as unknown as Prisma.InputJsonValue,
          metrics: metrics as unknown as Prisma.InputJsonValue,
          horizonDays: HORIZON_DAYS,
          windowDays: WINDOW_DAYS,
          trainedById: ctx.membershipId,
          trainedAt: now,
        },
        include: { trainedBy: { select: { user: { select: { fullName: true } } } } },
      });
      await this.audit.record(tx, ctx, {
        action: 'lead_scoring.trained',
        entityType: 'lead_score_model',
        entityId: created.id,
        after: { version: created.version, ...metrics },
      });
      return created;
    });
    const scored = await this.scoreOpenLeads(ctx.organizationId, now);
    return { model, scored };
  }

  /** Scores every open lead with the active model. Returns how many were scored (0 without a model). */
  scoreOpenLeads(organizationId: string, now = new Date()) {
    return this.db.tenant({ organizationId, userId: '' }, async (tx) => {
      const model = await tx.leadScoreModel.findFirst({ where: { organizationId, status: 'ACTIVE' } });
      if (!model) return 0;
      const weights = model.weights as unknown as Weights;
      const rows = await this.facts(
        tx,
        organizationId,
        // Open leads that have not booked yet: a lead with a confirmed booking is past the question.
        Prisma.sql`EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.organization_id = l.organization_id AND s.id = l.stage_id AND s.category::text = 'OPEN')
          AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.organization_id = l.organization_id AND b.lead_id = l.id AND b.status::text = 'CONFIRMED')`,
      );
      for (const r of rows) {
        const feats = features(toFacts(r));
        const p = predict(weights, feats);
        const data = {
          probabilityBp: Math.round(p * 10000),
          factors: explain(weights, feats) as unknown as Prisma.InputJsonValue,
          early: now.getTime() < r.created_at.getTime() + WINDOW_DAYS * DAY,
          scoredAt: now,
        };
        await tx.leadPrediction.upsert({
          where: { organizationId_leadId_modelId: { organizationId, leadId: r.id, modelId: model.id } },
          create: { organizationId, leadId: r.id, modelId: model.id, ...data },
          update: data,
        });
      }
      if (rows.length) this.logger.log(`Scored ${rows.length} open leads with model v${model.version}`);
      return rows.length;
    });
  }

  /** The daily job: rescore open leads in every organization with an active model. */
  async rescoreAll(now = new Date()) {
    const orgs = await this.db.global(
      (tx) => tx.$queryRaw<{ organization_id: string }[]>`SELECT organization_id FROM organizations_with_active_score_model()`,
    );
    let leads = 0;
    for (const { organization_id } of orgs) {
      try {
        leads += await this.scoreOpenLeads(organization_id, now);
      } catch (e) {
        // One organization's failure must not stop the others; its scores stay as they were.
        this.logger.error(`Rescoring failed for an organization: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { organizations: orgs.length, leads };
  }

  /** The active model and earlier versions, newest first. */
  models(ctx: TenantContext) {
    return this.db.tenant(ctx, (tx) =>
      tx.leadScoreModel.findMany({
        where: { organizationId: ctx.organizationId },
        orderBy: { version: 'desc' },
        take: 20,
        include: { trainedBy: { select: { user: { select: { fullName: true } } } } },
      }),
    );
  }

  /** A lead's score under the active model, if the member may see the lead. */
  leadPrediction(ctx: TenantContext, leadId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const lead = await tx.lead.findFirst({
        where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, await leadScopeWhere(tx, ctx)] },
        select: {
          id: true,
          mergedIntoId: true,
          stage: { select: { category: true } },
          bookings: { where: { status: 'CONFIRMED' }, select: { id: true } },
        },
      });
      if (!lead) throw notFound('Lead');
      // Only open leads that have not booked are scored; an older score must not linger on them.
      const scorable = !lead.mergedIntoId && lead.stage.category === 'OPEN' && lead.bookings.length === 0;
      const model = await tx.leadScoreModel.findFirst({ where: { organizationId: ctx.organizationId, status: 'ACTIVE' } });
      if (!model) return { model: null, prediction: null };
      if (!scorable) return { model, prediction: null };
      const prediction = await tx.leadPrediction.findUnique({
        where: { organizationId_leadId_modelId: { organizationId: ctx.organizationId, leadId, modelId: model.id } },
      });
      return { model, prediction };
    });
  }

  /** Open leads the member may see, most likely to book first. */
  top(ctx: TenantContext, limit: number, projectId?: string) {
    return this.db.tenant(ctx, async (tx) => {
      const model = await tx.leadScoreModel.findFirst({ where: { organizationId: ctx.organizationId, status: 'ACTIVE' } });
      if (!model) return { model: null, rows: [] };
      const rows = await tx.leadPrediction.findMany({
        where: {
          organizationId: ctx.organizationId,
          modelId: model.id,
          lead: {
            AND: [
              { organizationId: ctx.organizationId, mergedIntoId: null, stage: { category: 'OPEN' } },
              { bookings: { none: { status: 'CONFIRMED' } } },
              projectId ? { projectId } : {},
              await leadScopeWhere(tx, ctx),
            ],
          },
        },
        orderBy: [{ probabilityBp: 'desc' }, { leadId: 'asc' }],
        take: limit,
        include: {
          lead: {
            select: {
              id: true,
              source: true,
              contact: { select: { fullName: true } },
              stage: { select: { name: true } },
              owner: { select: { user: { select: { fullName: true } } } },
              project: { select: { name: true } },
            },
          },
        },
      });
      return { model, rows };
    });
  }
}
