import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public, RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import { piiFor } from '../../common/pii';
import type { TenantContext } from '../../common/tenant-context';
import * as D from './portal.dto';
import { Customer, type CustomerContext, PortalGuard } from './portal.guard';
import { PortalService } from './portal.service';

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const money = (v: bigint) => v.toString();
const meta = (req: Request & { id?: unknown }) => ({
  ip: req.ip,
  requestId: typeof req.id === 'string' || typeof req.id === 'number' ? String(req.id) : undefined,
});

type Bookings = Awaited<ReturnType<PortalService['bookings']>>;
const booking = (b: Bookings[number]) => ({
  id: b.id,
  number: `BK-${b.number}`,
  status: b.status,
  project: b.project.name,
  unit: { number: b.unit.unitNumber, floor: b.unit.floor, tower: b.unit.tower?.name ?? null, type: b.unit.unitType.name },
  agreedPriceMinor: money(b.agreedPriceMinor),
  currency: b.currency,
  confirmedAt: b.decidedAt,
});

/** Staff: give a lead's customer portal access, or take it away. */
@ApiTags('portal')
@ApiBearerAuth()
@Controller('leads/:id/portal-access')
export class PortalAccessController {
  constructor(private readonly portal: PortalService) {}

  @Get()
  @RequirePermissions('lead:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.portal.access(ctx, id);
    const pii = piiFor(ctx);
    return {
      data: {
        eligible: r.eligible,
        contactEmail: pii.email(r.contactEmail),
        masked: pii.masked,
        account: r.account
          ? {
              id: r.account.id,
              email: pii.email(r.account.email),
              status: r.account.status,
              invitedBy: r.account.invitedBy.user.fullName,
              createdAt: r.account.createdAt,
              revokedAt: r.account.revokedAt,
              lastLoginAt: r.account.lastLoginAt,
            }
          : null,
      },
    };
  }

  @Post()
  @RequirePermissions('portal:manage')
  async grant(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.GrantPortalDto) {
    // A member who sees the masked email must not save the mask as the sign-in address; leaving it out uses the real one.
    if (piiFor(ctx).masked && dto.email?.includes('***')) {
      throw businessRule('EMAIL_MASKED', "Leave the email empty to use the customer's email on file, or type the full address");
    }
    const r = await this.portal.grant(ctx, id, dto);
    return {
      data: { id: r.account.id, email: piiFor(ctx).email(r.account.email), status: r.account.status, emailDelivered: r.emailDelivered },
    };
  }

  @Post('revoke')
  @HttpCode(200)
  @RequirePermissions('portal:manage')
  async revoke(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const a = await this.portal.revoke(ctx, id);
    return { data: { id: a.id, email: piiFor(ctx).email(a.email), status: a.status } };
  }
}

/** Customers: sign in with a one-time email code. */
@ApiTags('portal')
@Public()
@Controller('portal/auth')
export class PortalAuthController {
  constructor(private readonly portal: PortalService) {}

  @Post('request-code')
  @HttpCode(202)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async requestCode(@Body() dto: D.RequestCodeDto, @Req() req: Request) {
    await this.portal.requestCode(dto, meta(req));
    return { data: { message: 'If this email has portal access, a sign-in code is on its way.' } };
  }

  @Post('verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async verify(@Body() dto: D.VerifyCodeDto, @Req() req: Request) {
    return { data: await this.portal.verify(dto, meta(req)) };
  }

  @Post('sign-out')
  @HttpCode(204)
  @UseGuards(PortalGuard)
  async signOut(@Customer() c: CustomerContext) {
    await this.portal.signOut(c);
  }
}

/** Customers: their own bookings, payments, progress and documents. Read-only. */
@ApiTags('portal')
@ApiBearerAuth()
@Public()
@UseGuards(PortalGuard)
@Controller('portal')
export class PortalController {
  constructor(private readonly portal: PortalService) {}

  @Get('me')
  async me(@Customer() c: CustomerContext) {
    return { data: await this.portal.me(c) };
  }

  @Get('bookings')
  async bookings(@Customer() c: CustomerContext) {
    return { data: (await this.portal.bookings(c)).map(booking) };
  }

  @Get('bookings/:id')
  async booking(@Customer() c: CustomerContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.portal.booking(c, id);
    const states = new Map(r.allocation.map((a) => [a.id, a]));
    const overdue = r.allocation.filter((a) => a.state === 'OVERDUE').reduce((s, a) => s + a.outstandingMinor, 0n);
    const refunded = r.refunds.filter((x) => x.status === 'PAID').reduce((s, x) => s + x.amountMinor, 0n);
    return {
      data: {
        booking: booking(r.booking),
        totals: {
          agreedMinor: money(r.booking.agreedPriceMinor),
          paidMinor: money(r.confirmed),
          outstandingMinor: money(r.booking.agreedPriceMinor - r.confirmed),
          overdueMinor: money(overdue),
          refundedMinor: money(refunded),
        },
        installments: (r.plan?.installments ?? []).map((i) => {
          const a = states.get(i.id)!;
          return {
            name: i.name,
            dueDate: ymd(i.dueDate),
            amountMinor: money(i.amountMinor),
            paidMinor: money(a.paidMinor),
            outstandingMinor: money(a.outstandingMinor),
            state: a.state,
          };
        }),
        payments: r.payments.map((p) => ({
          id: p.id,
          receipt: `RCPT-${p.receiptNumber}`,
          amountMinor: money(p.amountMinor),
          receivedOn: ymd(p.receivedOn),
          method: p.method,
        })),
        refunds: r.refunds.map((x) => ({ amountMinor: money(x.amountMinor), status: x.status, paidAt: x.paidAt })),
        onboarding: r.checklist
          ? {
              status: r.checklist.status,
              steps: r.checklist.steps.map((s) => ({ name: s.name, required: s.required, status: s.status, dueAt: s.dueAt })),
            }
          : null,
        documents: r.documents.map((d) => ({
          id: d.id,
          fileName: d.fileName,
          category: d.category,
          status: d.status,
          rejectionReason: d.rejectionReason,
          uploadedAt: d.createdAt,
        })),
      },
    };
  }

  @Get('payments/:id/receipt')
  async receipt(@Customer() c: CustomerContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.portal.receipt(c, id) };
  }

  @Get('documents/:id/content')
  async content(@Customer() c: CustomerContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { doc, stream } = await this.portal.content(c, id);
    res.setHeader('Content-Type', doc.contentType);
    res.setHeader('Content-Length', String(doc.sizeBytes));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${doc.fileName.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }
}
