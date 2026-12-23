import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { BudgetAlert, CampaignBudget } from '@reos/db';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { ymd } from '../campaigns/campaign-rules';
import type { BudgetSettingsView } from './budget-common';
import { BudgetSettingsService } from './budget-settings.service';
import type { Pacing } from './budget-rules';
import * as D from './budgets.dto';
import { BudgetRow, BudgetsService, type Routing } from './budgets.service';
import { SpendService } from './spend.service';

const s = (v: bigint | null | undefined) => (v === null || v === undefined ? null : v.toString());
const person = (m: { id: string; user: { fullName: string } } | null) => (m ? { id: m.id, fullName: m.user.fullName } : null);

function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

/** A budget version as the API shows it. Requested, approved and exposure figures are kept apart. */
const budget = (ctx: TenantContext, decidable: Set<string>) => (b: BudgetRow) => {
  const routing = b.routing as unknown as Routing | null;
  return {
    id: b.id,
    campaign: { id: b.campaign.id, code: b.campaign.code, name: b.campaign.name, company: b.campaign.company },
    number: b.number,
    kind: b.kind,
    type: b.type,
    currency: b.currency,
    requestedDailyMinor: s(b.requestedDailyMinor),
    /** Total exposure asked for: the figure approval limits apply to. */
    requestedTotalMinor: s(b.requestedTotalMinor),
    carriedMinor: s(b.carriedMinor),
    approvedDailyMinor: s(b.approvedDailyMinor),
    approvedTotalMinor: s(b.approvedTotalMinor),
    startDate: ymd(b.startDate),
    endDate: ymd(b.endDate),
    split: b.split,
    status: b.status,
    requestNote: b.requestNote,
    requestedBy: person(b.requestedBy),
    requestedAt: b.requestedAt,
    routedTo: routing
      ? {
          count: routing.approvers.length,
          ownerFallback: routing.ownerFallback,
          roles: [...new Set(routing.approvers.map((a) => a.basis.roleKey))],
        }
      : null,
    decidedBy: person(b.decidedBy),
    decidedAt: b.decidedAt,
    decisionNote: b.decisionNote,
    applyDueAt: b.applyDueAt,
    appliedAt: b.appliedAt,
    supersededAt: b.supersededAt,
    version: b.version,
    allowed: {
      decide: decidable.has(b.id),
      withdraw: b.status === 'REQUESTED' && b.requestedById === ctx.membershipId,
      confirmApplied: b.kind === 'REDUCTION' && b.status === 'APPROVED' && !b.appliedAt && ctx.permissions.has('budget:change'),
    },
  };
};

const plainBudget = (b: CampaignBudget | null) =>
  b && {
    id: b.id,
    number: b.number,
    kind: b.kind,
    type: b.type,
    currency: b.currency,
    requestedDailyMinor: s(b.requestedDailyMinor),
    requestedTotalMinor: s(b.requestedTotalMinor),
    approvedDailyMinor: s(b.approvedDailyMinor),
    approvedTotalMinor: s(b.approvedTotalMinor),
    startDate: ymd(b.startDate),
    endDate: ymd(b.endDate),
    status: b.status,
  };

const pacingView = (p: Pacing | null) =>
  p && {
    spentMinor: p.spentMinor.toString(),
    remainingMinor: p.remainingMinor.toString(),
    percentUsed: p.percentUsed,
    expectedToDateMinor: p.expectedToDateMinor.toString(),
    pace: p.pace,
    missingDays: p.missingDays,
  };

const alert = (a: BudgetAlert) => ({
  id: a.id,
  budgetId: a.budgetId,
  key: a.key,
  title: a.title,
  details: a.details,
  createdAt: a.createdAt,
});
const settingsView = (v: BudgetSettingsView) => v;

@ApiTags('budgets')
@ApiBearerAuth()
@Controller('campaigns/:campaignId')
export class CampaignBudgetsController {
  constructor(
    private readonly budgets: BudgetsService,
    private readonly spend: SpendService,
  ) {}

  @Get('budgets')
  @RequirePermissions('campaign:read')
  async list(@Tenant() ctx: TenantContext, @Param('campaignId', ParseUUIDPipe) campaignId: string) {
    const rows = await this.budgets.list(ctx, campaignId);
    return { data: rows.map(budget(ctx, await this.budgets.decidable(ctx, rows))) };
  }

  /** Ask for a budget or a change. A lower amount or earlier end applies at once (budget:change); anything else waits for approval. */
  @Post('budgets')
  @RequirePermissions('campaign:read')
  async request(@Tenant() ctx: TenantContext, @Param('campaignId', ParseUUIDPipe) campaignId: string, @Body() dto: D.RequestBudgetDto) {
    const row = await this.budgets.request(ctx, campaignId, dto);
    return { data: budget(ctx, await this.budgets.decidable(ctx, [row]))(row) };
  }

  @Get('budget-summary')
  @RequirePermissions('campaign:read')
  async summary(@Tenant() ctx: TenantContext, @Param('campaignId', ParseUUIDPipe) campaignId: string) {
    const r = await this.spend.summary(ctx, campaignId);
    return {
      data: {
        today: r.today,
        current: plainBudget(r.current),
        waiting: plainBudget(r.waiting),
        pacing: pacingView(r.pacing),
        otherCurrencyDays: r.otherCurrencyDays,
        totalSpend: r.totalSpend,
        lastEntry: r.lastEntry,
        reductionDue: r.reductionDue,
        alerts: r.alerts.map(alert),
        settings: settingsView(r.settings),
        gstIncluded: false,
        spendSource: 'manual',
      },
    };
  }

  @Get('spend')
  @RequirePermissions('campaign:read')
  async listSpend(@Tenant() ctx: TenantContext, @Param('campaignId', ParseUUIDPipe) campaignId: string, @Query() q: D.SpendQuery) {
    const rows = await this.spend.list(ctx, campaignId, q);
    return {
      data: rows.map((r) => ({
        id: r.id,
        date: ymd(r.spendDate),
        source: r.source,
        amountMinor: r.amountMinor.toString(),
        currency: r.currency,
        note: r.note,
        enteredBy: person(r.enteredBy),
        syncedAt: r.syncedAt,
        updatedAt: r.updatedAt,
      })),
    };
  }

  /** Enter each day's spend; a day already entered is replaced, never added to. */
  @Put('spend')
  @RequirePermissions('campaign:read', 'spend:manage')
  async setSpend(@Tenant() ctx: TenantContext, @Param('campaignId', ParseUUIDPipe) campaignId: string, @Body() dto: D.SetSpendDto) {
    return { data: await this.spend.set(ctx, campaignId, dto) };
  }
}

@ApiTags('budgets')
@ApiBearerAuth()
@Controller('budgets')
export class BudgetsController {
  constructor(private readonly budgets: BudgetsService) {}

  /** Requests this member may decide now: within their role's limit and not their own. */
  @Get('waiting')
  @RequirePermissions('campaign:read', 'budget:approve')
  async waiting(@Tenant() ctx: TenantContext) {
    const rows = await this.budgets.waitingForMe(ctx);
    return { data: rows.map(budget(ctx, new Set(rows.map((r) => r.id)))) };
  }

  @Get(':id')
  @RequirePermissions('campaign:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const row = await this.budgets.get(ctx, id);
    return { data: budget(ctx, await this.budgets.decidable(ctx, [row]))(row) };
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions('campaign:read', 'budget:approve')
  @ApiHeader({ name: 'If-Match', required: false })
  async approve(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.ApproveBudgetDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: budget(ctx, new Set())(await this.budgets.approve(ctx, id, dto, parseIfMatch(ifMatch))) };
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions('campaign:read', 'budget:approve')
  async reject(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.DecisionNoteDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: budget(ctx, new Set())(await this.budgets.reject(ctx, id, dto, parseIfMatch(ifMatch))) };
  }

  @Post(':id/send-back')
  @HttpCode(200)
  @RequirePermissions('campaign:read', 'budget:approve')
  async sendBack(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.DecisionNoteDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: budget(ctx, new Set())(await this.budgets.sendBack(ctx, id, dto, parseIfMatch(ifMatch))) };
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @RequirePermissions('campaign:read', 'budget:request')
  async withdraw(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: budget(ctx, new Set())(await this.budgets.withdraw(ctx, id, parseIfMatch(ifMatch))) };
  }

  /** Confirms the lowered budget was changed in Ads Manager too. */
  @Post(':id/applied')
  @HttpCode(200)
  @RequirePermissions('campaign:read', 'budget:change')
  async applied(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: budget(ctx, new Set())(await this.budgets.confirmApplied(ctx, id)) };
  }
}

@ApiTags('budgets')
@ApiBearerAuth()
@Controller('marketing/budget-settings')
export class BudgetSettingsController {
  constructor(private readonly settings: BudgetSettingsService) {}

  @Get()
  @RequirePermissions('campaign:read')
  async get(@Tenant() ctx: TenantContext) {
    return { data: await this.settings.get(ctx) };
  }

  @Put()
  @RequirePermissions('approval_rule:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async set(@Tenant() ctx: TenantContext, @Body() dto: D.BudgetSettingsDto, @Headers('if-match') ifMatch?: string) {
    return { data: await this.settings.set(ctx, dto, parseIfMatch(ifMatch)) };
  }
}
