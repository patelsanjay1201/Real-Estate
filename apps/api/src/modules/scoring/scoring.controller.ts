import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { band, label } from './model';
import { TopLeadsQuery } from './scoring.dto';
import type { ModelMetrics } from './scoring.service';
import { ScoringService } from './scoring.service';

type ModelRow = {
  id: string;
  version: number;
  status: string;
  weights: unknown;
  metrics: unknown;
  horizonDays: number;
  windowDays: number;
  trainedAt: Date;
  retiredAt: Date | null;
  trainedBy?: { user: { fullName: string } };
};

const metricsOf = (m: ModelRow) => m.metrics as ModelMetrics;

const model = (m: ModelRow, withWeights = false) => ({
  id: m.id,
  version: m.version,
  status: m.status,
  metrics: m.metrics,
  horizonDays: m.horizonDays,
  windowDays: m.windowDays,
  trainedAt: m.trainedAt,
  retiredAt: m.retiredAt,
  trainedBy: m.trainedBy ? { fullName: m.trainedBy.user.fullName } : undefined,
  // What the model learned, strongest first, in plain words (for admins only).
  ...(withWeights
    ? {
        weights: Object.entries((m.weights as { coefficients: Record<string, number> }).coefficients)
          .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
          .map(([feature, weight]) => ({ feature, label: label(feature), weight })),
      }
    : {}),
});

const prediction = (m: ModelRow, p: { probabilityBp: number; factors: unknown; early: boolean; scoredAt: Date }) => ({
  // AI output: a likelihood the model suggests, never written into the lead's own score.
  origin: 'AI_SUGGESTED',
  probability: p.probabilityBp / 10000,
  band: band(p.probabilityBp / 10000, metricsOf(m).baseRate),
  baseRate: metricsOf(m).baseRate,
  factors: p.factors,
  early: p.early,
  scoredAt: p.scoredAt,
  modelVersion: m.version,
});

@ApiTags('lead-scoring')
@ApiBearerAuth()
@Controller()
export class ScoringController {
  constructor(private readonly scoring: ScoringService) {}

  /** The active model and earlier versions, with what each learned and how well it ranks held-back leads. */
  @Get('lead-scoring/models')
  @RequirePermissions('scoring:manage')
  async models(@Tenant() ctx: TenantContext) {
    return { data: (await this.scoring.models(ctx)).map((m) => model(m, true)) };
  }

  /** Trains a new model on the organization's past leads, makes it active and scores open leads. */
  @Post('lead-scoring/train')
  @HttpCode(201)
  @RequirePermissions('scoring:manage')
  async train(@Tenant() ctx: TenantContext) {
    const r = await this.scoring.train(ctx);
    return { data: { ...model(r.model, true), scoredLeads: r.scored } };
  }

  /** Open leads the member may see, most likely to book first. */
  @Get('lead-scoring/top')
  @RequirePermissions('lead:read')
  async top(@Tenant() ctx: TenantContext, @Query() q: TopLeadsQuery) {
    const r = await this.scoring.top(ctx, q.limit, q.projectId);
    return {
      data: r.rows.map((p) => ({
        lead: {
          id: p.lead.id,
          fullName: p.lead.contact.fullName,
          source: p.lead.source,
          stage: p.lead.stage.name,
          owner: p.lead.owner?.user.fullName ?? null,
          project: p.lead.project?.name ?? null,
        },
        ...prediction(r.model!, p),
      })),
      model: r.model ? model(r.model) : null,
    };
  }

  /** A lead's likelihood of booking under the active model; null when there is no model or score yet. */
  @Get('leads/:id/prediction')
  @RequirePermissions('lead:read')
  async lead(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.scoring.leadPrediction(ctx, id);
    return {
      data: r.model && r.prediction ? prediction(r.model, r.prediction) : null,
      model: r.model ? model(r.model) : null,
    };
  }
}
