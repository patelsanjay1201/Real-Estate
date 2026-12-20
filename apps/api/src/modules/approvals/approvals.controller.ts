import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { SetApprovalRulesDto } from './approvals.dto';
import { ApprovalRulesService } from './approvals.service';

@ApiTags('approval-rules')
@ApiBearerAuth()
@Controller('approval-rules')
export class ApprovalRulesController {
  constructor(private readonly rules: ApprovalRulesService) {}

  @Get()
  @RequirePermissions('approval_rule:manage')
  async list(@Tenant() ctx: TenantContext) {
    return { data: await this.rules.list(ctx) };
  }

  /** Replaces the set of limits for one action; each changed role gets a new rule version. */
  @Put(':action')
  @RequirePermissions('approval_rule:manage')
  async set(@Tenant() ctx: TenantContext, @Param('action') action: string, @Body() dto: SetApprovalRulesDto) {
    return { data: await this.rules.set(ctx, action, dto) };
  }
}
