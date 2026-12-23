import { Body, Controller, Get, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../../common/decorators';
import { toPage } from '../../common/pagination';
import * as D from './partners.dto';
import { Partner, type PartnerContext, PartnerGuard } from './partner.guard';
import { PartnerPortalService } from './partner-portal.service';
import { PartnerRegistrationsService, type RegistrationRow } from './partner-registrations.service';
import { effectiveStatus } from './partner-rules';

const meta = (req: Request & { id?: unknown }) => ({
  ip: req.ip,
  requestId: typeof req.id === 'string' || typeof req.id === 'number' ? String(req.id) : undefined,
});

/**
 * What a partner sees of a registration: what they typed, whether it is protected, and the stage while it is
 * theirs (protected, or already earning a commission). For a duplicate, nothing about the existing customer.
 */
const registration = (r: RegistrationRow & { commissions?: { status: string }[] }) => {
  const status = effectiveStatus(r);
  const theirs = status === 'PROTECTED' || !!r.commissions?.some((c) => c.status !== 'CANCELLED');
  const lead = r.lead.mergedInto ?? r.lead;
  return {
    id: r.id,
    customer: { name: r.customerName, phone: r.customerPhone, email: r.customerEmail },
    project: r.project?.name ?? null,
    status,
    registeredAt: r.registeredAt,
    protectedUntil: r.protectedUntil,
    stage: theirs ? lead.stage.name : null,
  };
};

type Commissions = Awaited<ReturnType<PartnerPortalService['commissions']>>;
const commission = (c: Commissions[number]) => {
  // An amount nobody has approved yet is not a promise, so it is not shown.
  const decided = c.status === 'APPROVED' || c.status === 'PAID';
  return {
    id: c.id,
    customer: c.registration.customerName,
    project: c.booking.project.name,
    status: c.status === 'DRAFT' || c.status === 'PENDING_APPROVAL' ? 'IN_REVIEW' : c.status,
    amountMinor: decided ? c.amountMinor.toString() : null,
    currency: c.currency,
    createdAt: c.createdAt,
    paidAt: c.paidAt,
    paidReference: c.paidReference,
  };
};

/** Channel partners: sign in with a one-time email code. */
@ApiTags('partner portal')
@Public()
@Controller('partner-portal/auth')
export class PartnerAuthController {
  constructor(private readonly portal: PartnerPortalService) {}

  @Post('request-code')
  @HttpCode(202)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async requestCode(@Body() dto: D.PartnerRequestCodeDto, @Req() req: Request) {
    await this.portal.requestCode(dto, meta(req));
    return { data: { message: 'If this email has partner access, a sign-in code is on its way.' } };
  }

  @Post('verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async verify(@Body() dto: D.PartnerVerifyCodeDto, @Req() req: Request) {
    return { data: await this.portal.verify(dto, meta(req)) };
  }

  @Post('sign-out')
  @HttpCode(204)
  @UseGuards(PartnerGuard)
  async signOut(@Partner() p: PartnerContext) {
    await this.portal.signOut(p);
  }
}

/** Channel partners: register customers, and follow their own registrations and commissions. */
@ApiTags('partner portal')
@ApiBearerAuth()
@Public()
@UseGuards(PartnerGuard)
@Controller('partner-portal')
export class PartnerPortalController {
  constructor(
    private readonly portal: PartnerPortalService,
    private readonly registrations: PartnerRegistrationsService,
  ) {}

  @Get('me')
  async me(@Partner() p: PartnerContext) {
    return { data: await this.portal.me(p) };
  }

  @Get('projects')
  async projects(@Partner() p: PartnerContext) {
    return { data: await this.portal.projects(p) };
  }

  @Get('leads')
  async leads(@Partner() p: PartnerContext, @Query() q: D.PortalPageQuery) {
    return toPage(await this.portal.registrations(p, q), q.limit, registration);
  }

  /** Limited, because each answer says whether the developer already knows a phone number. */
  @Post('leads')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async register(@Partner() p: PartnerContext, @Body() dto: D.RegisterCustomerDto) {
    return { data: registration(await this.registrations.register({ kind: 'partner', ...p }, p.partnerId, dto)) };
  }

  @Get('commissions')
  async commissions(@Partner() p: PartnerContext, @Query() q: D.PortalPageQuery) {
    return toPage(await this.portal.commissions(p, q), q.limit, commission);
  }
}
