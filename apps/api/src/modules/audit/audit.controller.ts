import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { cursorArgs, PageQuery, toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';

class AuditQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() entityType?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() entityId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() action?: string;
}

@ApiTags('audit')
@ApiBearerAuth()
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  @RequirePermissions('audit:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: AuditQuery) {
    const rows = await this.db.tenant(ctx, (tx) =>
      tx.auditLog.findMany({
        where: { organizationId: ctx.organizationId, entityType: q.entityType, entityId: q.entityId, action: q.action },
        ...cursorArgs(q),
        orderBy: { id: 'desc' },
      }),
    );
    return toPage(rows, q.limit, (r) => ({
      id: r.id,
      action: r.action,
      actorType: r.actorType,
      actorId: r.actorId,
      entityType: r.entityType,
      entityId: r.entityId,
      before: r.before,
      after: r.after,
      requestId: r.requestId,
      occurredAt: r.occurredAt,
    }));
  }
}
