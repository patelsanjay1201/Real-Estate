import { Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { SlaService } from './sla.service';

@ApiTags('sla')
@ApiBearerAuth()
@Controller()
export class SlaController {
  constructor(private readonly sla: SlaService) {}

  /** Emails the caller a test of the escalation messages; no lead changes. */
  @Post('sla/test-escalation')
  @HttpCode(200)
  @RequirePermissions('org:update')
  async test(@Tenant() ctx: TenantContext) {
    return { data: await this.sla.sendTest(ctx) };
  }
}
