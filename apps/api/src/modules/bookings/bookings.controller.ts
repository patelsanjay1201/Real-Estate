import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import { piiFor } from '../../common/pii';
import type { TenantContext } from '../../common/tenant-context';
import * as D from './bookings.dto';
import { BookingsService, type BookingRow } from './bookings.service';

/** Phone numbers are masked for members without customer:pii:read (common/pii.ts). */
type Pii = ReturnType<typeof piiFor>;

const person = (m: { id: string; user: { fullName: string } } | null) => (m ? { id: m.id, fullName: m.user.fullName } : null);

const booking = (b: BookingRow, pii: Pii) => ({
  id: b.id,
  number: `BK-${b.number}`,
  status: b.status,
  lead: { id: b.lead.id, name: b.lead.contact.fullName, phone: pii.phone(b.lead.contact.phone) },
  project: b.project,
  unit: {
    id: b.unit.id,
    unitNumber: b.unit.unitNumber,
    floor: b.unit.floor,
    tower: b.unit.tower?.name ?? null,
    unitType: b.unit.unitType.name,
    status: b.unit.status,
  },
  // Money as strings of minor units, with the currency.
  listPriceMinor: b.listPriceMinor.toString(),
  agreedPriceMinor: b.agreedPriceMinor.toString(),
  discountMinor: (b.listPriceMinor - b.agreedPriceMinor).toString(),
  currency: b.currency,
  notes: b.notes,
  requestedBy: person(b.requestedBy),
  requestedAt: b.createdAt,
  decidedBy: person(b.decidedBy),
  decidedAt: b.decidedAt,
  rejectionReason: b.rejectionReason,
  cancellation: b.cancelRequestedAt
    ? {
        requestedById: b.cancelRequestedById,
        requestedAt: b.cancelRequestedAt,
        reason: b.cancelReason,
        decidedById: b.cancelDecidedById,
        decidedAt: b.cancelDecidedAt,
        rejectionReason: b.cancelRejectionReason,
        pending: !b.cancelDecidedAt,
      }
    : null,
  withdrawReason: b.status === 'WITHDRAWN' ? b.cancelReason : null,
  agreement: {
    // NOT_SENT → SENT → SIGNED (waiting for a second person) → CONFIRMED
    status: b.agreementConfirmedAt ? 'CONFIRMED' : b.agreementSignedAt ? 'SIGNED' : b.agreementSentAt ? 'SENT' : 'NOT_SENT',
    sentAt: b.agreementSentAt,
    sentBy: person(b.agreementSentBy),
    signedOn: b.agreementSignedOn ? b.agreementSignedOn.toISOString().slice(0, 10) : null,
    registrationRef: b.agreementRegistrationRef,
    signedRecordedBy: person(b.agreementSignedBy),
    signedRecordedAt: b.agreementSignedAt,
    confirmedBy: person(b.agreementConfirmedBy),
    confirmedAt: b.agreementConfirmedAt,
    returnReason: b.agreementReturnReason,
  },
  version: b.version,
});

function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

@ApiTags('bookings')
@ApiBearerAuth()
@Controller()
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get('bookings')
  @RequirePermissions('booking:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.BookingQuery) {
    const page = await this.bookings.list(ctx, q);
    return { data: page.data.map((x) => booking(x, piiFor(ctx))), page: page.page };
  }

  @Get('bookings/:id')
  @RequirePermissions('booking:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: booking(await this.bookings.get(ctx, id), piiFor(ctx)) };
  }

  @Get('leads/:id/bookings')
  @RequirePermissions('booking:read')
  async forLead(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: (await this.bookings.forLead(ctx, id)).map((x) => booking(x, piiFor(ctx))) };
  }

  @Post('leads/:id/bookings')
  @RequirePermissions('booking:create')
  async request(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.RequestBookingDto) {
    return { data: booking(await this.bookings.request(ctx, id, dto), piiFor(ctx)) };
  }

  @Post('bookings/:id/approve')
  @HttpCode(200)
  @RequirePermissions('booking:approve')
  @ApiHeader({ name: 'If-Match', required: false })
  async approve(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: booking(await this.bookings.approve(ctx, id, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('bookings/:id/reject')
  @HttpCode(200)
  @RequirePermissions('booking:approve')
  @ApiHeader({ name: 'If-Match', required: false })
  async reject(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.ReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: booking(await this.bookings.reject(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('bookings/:id/withdraw')
  @HttpCode(200)
  @RequirePermissions('booking:create')
  @ApiHeader({ name: 'If-Match', required: false })
  async withdraw(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.ReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: booking(await this.bookings.withdraw(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('bookings/:id/cancellation')
  @HttpCode(200)
  @RequirePermissions('booking:create')
  @ApiHeader({ name: 'If-Match', required: false })
  async requestCancellation(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.ReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: booking(await this.bookings.requestCancellation(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('bookings/:id/cancellation/approve')
  @HttpCode(200)
  @RequirePermissions('booking:approve')
  @ApiHeader({ name: 'If-Match', required: false })
  async approveCancellation(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: booking(await this.bookings.approveCancellation(ctx, id, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('bookings/:id/cancellation/reject')
  @HttpCode(200)
  @RequirePermissions('booking:approve')
  @ApiHeader({ name: 'If-Match', required: false })
  async rejectCancellation(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.ReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: booking(await this.bookings.rejectCancellation(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('bookings/:id/agreement/sent')
  @HttpCode(200)
  @RequirePermissions('agreement:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async agreementSent(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.AgreementSentDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: booking(await this.bookings.agreementSent(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('bookings/:id/agreement/signed')
  @HttpCode(200)
  @RequirePermissions('agreement:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async agreementSigned(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.AgreementSignedDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: booking(await this.bookings.agreementSigned(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('bookings/:id/agreement/confirm')
  @HttpCode(200)
  @RequirePermissions('booking:approve')
  @ApiHeader({ name: 'If-Match', required: false })
  async agreementConfirm(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: booking(await this.bookings.agreementConfirm(ctx, id, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }

  @Post('bookings/:id/agreement/return')
  @HttpCode(200)
  @RequirePermissions('booking:approve')
  @ApiHeader({ name: 'If-Match', required: false })
  async agreementReturn(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.ReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: booking(await this.bookings.agreementReturn(ctx, id, dto, parseIfMatch(ifMatch)), piiFor(ctx)) };
  }
}
