import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import { piiFor } from '../../common/pii';
import type { TenantContext } from '../../common/tenant-context';
import * as D from './payments.dto';
import { type PaymentRow, PaymentsService, type RefundRow } from './payments.service';

const person = (m: { id: string; user: { fullName: string } } | null) => (m ? { id: m.id, fullName: m.user.fullName } : null);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const money = (v: bigint) => v.toString();

const payment = (p: PaymentRow) => ({
  id: p.id,
  booking: { id: p.booking.id, number: `BK-${p.booking.number}`, leadId: p.booking.lead.id, customer: p.booking.lead.contact.fullName },
  amountMinor: money(p.amountMinor),
  currency: p.currency,
  receivedOn: ymd(p.receivedOn),
  method: p.method,
  reference: p.reference,
  note: p.note,
  status: p.status,
  receipt: p.receiptNumber ? `RCPT-${p.receiptNumber}` : null,
  recordedBy: person(p.recordedBy),
  recordedAt: p.createdAt,
  decidedBy: person(p.decidedBy),
  decidedAt: p.decidedAt,
  rejectionReason: p.rejectionReason,
  version: p.version,
});

const refund = (r: RefundRow) => ({
  id: r.id,
  booking: { id: r.booking.id, number: `BK-${r.booking.number}`, leadId: r.booking.lead.id, customer: r.booking.lead.contact.fullName },
  amountMinor: money(r.amountMinor),
  currency: r.currency,
  reason: r.reason,
  status: r.status,
  requestedBy: person(r.requestedBy),
  requestedAt: r.createdAt,
  decidedBy: person(r.decidedBy),
  decidedAt: r.decidedAt,
  rejectionReason: r.rejectionReason,
  paidReference: r.paidReference,
  paidAt: r.paidAt,
  version: r.version,
});

type Summary = Awaited<ReturnType<PaymentsService['summary']>>;
const summary = (s: Summary) => ({
  booking: { id: s.booking.id, number: `BK-${s.booking.number}`, status: s.booking.status, currency: s.booking.currency },
  plan: s.plan
    ? {
        id: s.plan.id,
        status: s.plan.status,
        submittedBy: person(s.plan.submittedBy),
        submittedAt: s.plan.submittedAt,
        decidedBy: person(s.plan.decidedBy),
        decidedAt: s.plan.decidedAt,
        rejectionReason: s.plan.rejectionReason,
        installments: s.plan.installments.map((i) => {
          const a = s.allocation.get(i.id);
          return {
            id: i.id,
            position: i.position,
            name: i.name,
            dueDate: ymd(i.dueDate),
            amountMinor: money(i.amountMinor),
            paidMinor: a ? money(a.paidMinor) : null,
            outstandingMinor: a ? money(a.outstandingMinor) : null,
            state: a?.state ?? null,
          };
        }),
        version: s.plan.version,
      }
    : null,
  payments: s.payments.map(payment),
  refunds: s.refunds.map(refund),
  totals: Object.fromEntries(Object.entries(s.totals).map(([k, v]) => [k, money(v)])),
});

function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

@ApiTags('payments')
@ApiBearerAuth()
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('bookings/:id/payments')
  @RequirePermissions('payment:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: summary(await this.payments.summary(ctx, id)) };
  }

  @Put('bookings/:id/payment-plan')
  @RequirePermissions('payment:record')
  @ApiHeader({ name: 'If-Match', required: false, description: "The plan's version" })
  async setPlan(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.PlanDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: summary(await this.payments.setPlan(ctx, id, dto, parseIfMatch(ifMatch))) };
  }

  @Post('bookings/:id/payment-plan/submit')
  @HttpCode(200)
  @RequirePermissions('payment:record')
  async submitPlan(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: summary(await this.payments.submitPlan(ctx, id, parseIfMatch(ifMatch))) };
  }

  @Post('bookings/:id/payment-plan/approve')
  @HttpCode(200)
  @RequirePermissions('payment:approve')
  async approvePlan(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: summary(await this.payments.decidePlan(ctx, id, true, undefined, parseIfMatch(ifMatch))) };
  }

  @Post('bookings/:id/payment-plan/reject')
  @HttpCode(200)
  @RequirePermissions('payment:approve')
  async rejectPlan(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.ReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: summary(await this.payments.decidePlan(ctx, id, false, dto.reason, parseIfMatch(ifMatch))) };
  }

  @Get('payment-plans')
  @RequirePermissions('payment:read')
  async plans(@Tenant() ctx: TenantContext, @Query() q: D.PlanQuery) {
    const page = await this.payments.listPlans(ctx, q);
    return {
      data: page.data.map((p) => ({
        id: p.id,
        booking: {
          id: p.booking.id,
          number: `BK-${p.booking.number}`,
          leadId: p.booking.lead.id,
          customer: p.booking.lead.contact.fullName,
        },
        status: p.status,
        installments: p.installments.length,
        totalMinor: money(p.installments.reduce((s, i) => s + i.amountMinor, 0n)),
        submittedBy: person(p.submittedBy),
        submittedAt: p.submittedAt,
        decidedBy: person(p.decidedBy),
        decidedAt: p.decidedAt,
        version: p.version,
      })),
      page: page.page,
    };
  }

  @Post('bookings/:id/payments')
  @RequirePermissions('payment:record')
  async record(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.RecordPaymentDto) {
    return { data: payment(await this.payments.record(ctx, id, dto)) };
  }

  @Get('payments')
  @RequirePermissions('payment:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.PaymentQuery) {
    const page = await this.payments.listPayments(ctx, q);
    return { data: page.data.map(payment), page: page.page };
  }

  @Get('payments/:id/receipt')
  @RequirePermissions('payment:read')
  async receipt(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.payments.receipt(ctx, id) };
  }

  @Post('payments/:id/confirm')
  @HttpCode(200)
  @RequirePermissions('payment:approve')
  async confirm(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: payment(await this.payments.confirm(ctx, id, parseIfMatch(ifMatch))) };
  }

  @Post('payments/:id/reject')
  @HttpCode(200)
  @RequirePermissions('payment:approve')
  async reject(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.ReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: payment(await this.payments.rejectPayment(ctx, id, dto.reason, parseIfMatch(ifMatch))) };
  }

  @Get('dues')
  @RequirePermissions('payment:read')
  async dues(@Tenant() ctx: TenantContext) {
    const rows = await this.payments.overdue(ctx);
    const pii = piiFor(ctx);
    return {
      data: rows.map((r) => ({
        installment: {
          id: r.installment.id,
          name: r.installment.name,
          dueDate: ymd(r.installment.dueDate),
          amountMinor: money(r.installment.amountMinor),
        },
        paidMinor: money(r.state.paidMinor),
        outstandingMinor: money(r.state.outstandingMinor),
        booking: {
          id: r.booking.id,
          number: `BK-${r.booking.number}`,
          currency: r.booking.currency,
          project: r.booking.project.name,
          unitNumber: r.booking.unit.unitNumber,
          lead: { id: r.booking.lead.id, name: r.booking.lead.contact.fullName, phone: pii.phone(r.booking.lead.contact.phone) },
        },
      })),
    };
  }

  @Post('bookings/:id/refunds')
  @RequirePermissions('payment:record')
  async requestRefund(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.RefundDto) {
    return { data: refund(await this.payments.requestRefund(ctx, id, dto)) };
  }

  @Get('refunds')
  @RequirePermissions('payment:read')
  async refunds(@Tenant() ctx: TenantContext, @Query() q: D.RefundQuery) {
    const page = await this.payments.listRefunds(ctx, q);
    return { data: page.data.map(refund), page: page.page };
  }

  @Post('refunds/:id/approve')
  @HttpCode(200)
  @RequirePermissions('payment:approve')
  async approveRefund(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: refund(await this.payments.decideRefund(ctx, id, true, undefined, parseIfMatch(ifMatch))) };
  }

  @Post('refunds/:id/reject')
  @HttpCode(200)
  @RequirePermissions('payment:approve')
  async rejectRefund(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.ReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: refund(await this.payments.decideRefund(ctx, id, false, dto.reason, parseIfMatch(ifMatch))) };
  }

  @Post('refunds/:id/paid')
  @HttpCode(200)
  @RequirePermissions('payment:approve')
  async paid(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.PaidOutDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: refund(await this.payments.paidOut(ctx, id, dto.reference, parseIfMatch(ifMatch))) };
  }
}
