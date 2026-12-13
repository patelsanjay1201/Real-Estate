import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { AnalyticsQuery } from './analytics.dto';
import { AnalyticsService } from './analytics.service';

const money = (rows: { currency: string; amountMinor: bigint }[]) =>
  rows.map((r) => ({ currency: r.currency, amountMinor: r.amountMinor.toString() }));

@ApiTags('analytics')
@ApiBearerAuth()
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  /** Sales and marketing overview for a period, limited to the leads the member may see. */
  @Get('overview')
  @RequirePermissions('analytics:read')
  async overview(@Tenant() ctx: TenantContext, @Query() q: AnalyticsQuery) {
    const r = await this.analytics.overview(ctx, q);
    return {
      data: {
        ...r,
        sales: {
          ...r.sales,
          bookedValue: money(r.sales.bookedValue),
          discounts: money(r.sales.discounts),
          cancelledValue: money(r.sales.cancelledValue),
        },
        collections: r.collections
          ? {
              payments: r.collections.payments,
              received: money(r.collections.received),
              refunded: money(r.collections.refunded),
              awaitingConfirmation: money(r.collections.awaitingConfirmation),
            }
          : null,
      },
    };
  }
}
