import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import { toPage } from '../../common/pagination';
import { piiFor } from '../../common/pii';
import type { TenantContext } from '../../common/tenant-context';
import { type CommissionRow, CommissionsService } from './commissions.service';
import * as D from './partners.dto';
import { PartnerRegistrationsService, type RegistrationRow } from './partner-registrations.service';
import { effectiveStatus, maskTaxId } from './partner-rules';
import { type PartnerRow, PartnersService } from './partners.service';

/** Optional optimistic lock: If-Match: "<version>" (quotes optional). */
function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

const who = (m: { id: string; user: { fullName: string } } | null) => (m ? { id: m.id, fullName: m.user.fullName } : null);

const partner = (ctx: TenantContext) => (p: PartnerRow) => {
  // Tax numbers in full only for the people who handle commissions.
  const full = ctx.permissions.has('partner:commission:manage');
  return {
    id: p.id,
    firmName: p.firmName,
    reraNumber: p.reraNumber,
    contactName: p.contactName,
    phone: p.phone,
    email: p.email,
    city: p.city,
    pan: full ? p.pan : maskTaxId(p.pan),
    gstin: full ? p.gstin : maskTaxId(p.gstin),
    status: p.status,
    suspendReason: p.suspendReason,
    commission: p.commissionType
      ? { type: p.commissionType, rateBps: p.commissionRateBps, fixedMinor: p.commissionFixedMinor?.toString() ?? null }
      : null,
    notes: p.notes,
    manager: p.manager ? { ...who(p.manager)!, active: p.manager.status === 'ACTIVE' } : null,
    createdAt: p.createdAt,
    version: p.version,
  };
};

const registration = (ctx: TenantContext) => (r: RegistrationRow) => {
  const pii = piiFor(ctx);
  const lead = r.lead.mergedInto ?? r.lead;
  return {
    id: r.id,
    partner: { id: r.partner.id, firmName: r.partner.firmName },
    status: effectiveStatus(r),
    customer: { name: r.customerName, phone: pii.phone(r.customerPhone), email: pii.email(r.customerEmail) },
    project: r.project,
    requirements: r.requirements,
    registeredAt: r.registeredAt,
    protectedUntil: r.protectedUntil,
    registeredBy: r.registeredBy
      ? { kind: 'MEMBER', fullName: r.registeredBy.user.fullName }
      : { kind: 'PARTNER', fullName: r.partnerUser?.fullName ?? null },
    released: r.releasedAt ? { at: r.releasedAt, by: r.releasedBy?.user.fullName ?? null, reason: r.releaseReason } : null,
    lead: { id: lead.id, stage: lead.stage },
  };
};

const commission = (ctx: TenantContext) => (c: CommissionRow) => {
  const mine = c.submittedBy?.id === ctx.membershipId;
  const manage = ctx.permissions.has('partner:commission:manage');
  const decide = ctx.permissions.has('partner:commission:approve') && c.status === 'PENDING_APPROVAL' && !mine;
  return {
    id: c.id,
    partner: { id: c.partner.id, firmName: c.partner.firmName },
    booking: {
      id: c.booking.id,
      number: `BK-${c.booking.number}`,
      leadId: c.booking.leadId,
      customer: c.booking.lead.contact.fullName,
      project: c.booking.project.name,
      unit: c.booking.unit.unitNumber,
    },
    status: c.status,
    basisMinor: c.basisMinor.toString(),
    terms: { type: c.commissionType, rateBps: c.rateBps },
    computedMinor: c.computedMinor.toString(),
    amountMinor: c.amountMinor.toString(),
    adjustReason: c.adjustReason,
    currency: c.currency,
    submittedBy: who(c.submittedBy),
    submittedAt: c.submittedAt,
    decidedBy: who(c.decidedBy),
    decidedAt: c.decidedAt,
    returnReason: c.returnReason,
    paid: c.paidAt ? { at: c.paidAt, by: who(c.paidBy), reference: c.paidReference } : null,
    bookingCancelledAt: c.bookingCancelledAt,
    createdAt: c.createdAt,
    version: c.version,
    allowed: { submit: manage && c.status === 'DRAFT', decide, markPaid: manage && c.status === 'APPROVED' },
  };
};

type PartnerUserRow = Awaited<ReturnType<PartnersService['users']>>[number];
const partnerUser = (u: PartnerUserRow) => ({
  id: u.id,
  fullName: u.fullName,
  email: u.email,
  status: u.status,
  invitedBy: u.invitedBy.user.fullName,
  createdAt: u.createdAt,
  lastLoginAt: u.lastLoginAt,
});

@ApiTags('partners')
@ApiBearerAuth()
@Controller('partners')
export class PartnersController {
  constructor(
    private readonly partners: PartnersService,
    private readonly registrations: PartnerRegistrationsService,
  ) {}

  @Get()
  @RequirePermissions('partner:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.PartnerQuery) {
    return toPage(await this.partners.list(ctx, q), q.limit, partner(ctx));
  }

  @Post()
  @RequirePermissions('partner:manage')
  async create(@Tenant() ctx: TenantContext, @Body() dto: D.CreatePartnerDto) {
    return { data: partner(ctx)(await this.partners.create(ctx, dto)) };
  }

  @Get('settings')
  @RequirePermissions('partner:read')
  async settings(@Tenant() ctx: TenantContext) {
    return { data: await this.partners.settings(ctx) };
  }

  @Put('settings')
  @RequirePermissions('partner:manage')
  async saveSettings(@Tenant() ctx: TenantContext, @Body() dto: D.PartnerSettingsDto) {
    return { data: await this.partners.saveSettings(ctx, dto) };
  }

  @Get(':id')
  @RequirePermissions('partner:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: partner(ctx)(await this.partners.get(ctx, id)) };
  }

  @Patch(':id')
  @RequirePermissions('partner:manage')
  @ApiHeader({ name: 'If-Match', required: false, description: 'Record version; the update fails with 412 if it changed' })
  async update(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.UpdatePartnerDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: partner(ctx)(await this.partners.update(ctx, id, dto, parseIfMatch(ifMatch))) };
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermissions('partner:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async activate(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: partner(ctx)(await this.partners.activate(ctx, id, parseIfMatch(ifMatch))) };
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @RequirePermissions('partner:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async suspend(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.ReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: partner(ctx)(await this.partners.suspend(ctx, id, dto.reason, parseIfMatch(ifMatch))) };
  }

  /** People at the partner who may sign in to the partner portal. */
  @Get(':id/users')
  @RequirePermissions('partner:read')
  async users(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: (await this.partners.users(ctx, id)).map(partnerUser) };
  }

  @Post(':id/users')
  @RequirePermissions('partner:manage')
  async invite(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.InvitePartnerUserDto) {
    const r = await this.partners.invite(ctx, id, dto);
    return { data: { ...partnerUser(r.user), emailDelivered: r.emailDelivered } };
  }

  @Post(':id/users/:userId/revoke')
  @HttpCode(200)
  @RequirePermissions('partner:manage')
  async revoke(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string) {
    return { data: partnerUser(await this.partners.revoke(ctx, id, userId)) };
  }

  @Get(':id/registrations')
  @RequirePermissions('partner:read', 'lead:read')
  async listRegistrations(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: D.RegistrationQuery) {
    return toPage(await this.registrations.list(ctx, id, q), q.limit, registration(ctx));
  }

  /** Registers a customer on the partner's behalf (a call, a message, a visit to the office). */
  @Post(':id/registrations')
  @RequirePermissions('partner:read', 'lead:create')
  async register(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.RegisterCustomerDto) {
    return { data: registration(ctx)(await this.registrations.register({ kind: 'member', ctx }, id, dto)) };
  }
}

@ApiTags('partners')
@ApiBearerAuth()
@Controller('partner-registrations')
export class PartnerRegistrationsController {
  constructor(private readonly registrations: PartnerRegistrationsService) {}

  @Post(':id/release')
  @HttpCode(200)
  @RequirePermissions('partner:release')
  async release(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.ReasonDto) {
    return { data: registration(ctx)(await this.registrations.release(ctx, id, dto.reason)) };
  }
}

@ApiTags('partners')
@ApiBearerAuth()
@Controller('leads/:id/partner-registrations')
export class LeadPartnerController {
  constructor(private readonly registrations: PartnerRegistrationsService) {}

  /** Which partners registered this lead's customer, and whose protection is running. No commission terms. */
  @Get()
  @RequirePermissions('lead:read')
  async forLead(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const rows = await this.registrations.forLead(ctx, id);
    return {
      data: rows.map((r) => ({
        id: r.id,
        partner: { id: r.partner.id, firmName: r.partner.firmName },
        status: effectiveStatus(r),
        registeredAt: r.registeredAt,
        protectedUntil: r.protectedUntil,
      })),
    };
  }
}

@ApiTags('partners')
@ApiBearerAuth()
@Controller('partner-commissions')
export class PartnerCommissionsController {
  constructor(private readonly commissions: CommissionsService) {}

  @Get()
  @RequirePermissions('partner:read', 'booking:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.CommissionQuery) {
    return toPage(await this.commissions.list(ctx, q), q.limit, commission(ctx));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermissions('partner:commission:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async submit(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.SubmitCommissionDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: commission(ctx)(await this.commissions.submit(ctx, id, dto, parseIfMatch(ifMatch))) };
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions('partner:commission:approve')
  @ApiHeader({ name: 'If-Match', required: false })
  async approve(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: commission(ctx)(await this.commissions.approve(ctx, id, parseIfMatch(ifMatch))) };
  }

  /** Sends it back to draft with a reason. */
  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions('partner:commission:approve')
  @ApiHeader({ name: 'If-Match', required: false })
  async reject(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.ReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: commission(ctx)(await this.commissions.sendBack(ctx, id, dto.reason, parseIfMatch(ifMatch))) };
  }

  @Post(':id/mark-paid')
  @HttpCode(200)
  @RequirePermissions('partner:commission:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async markPaid(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.PaidDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: commission(ctx)(await this.commissions.markPaid(ctx, id, dto.reference, parseIfMatch(ifMatch))) };
  }
}
