import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { CreateRoleDto, UpdateRoleDto } from './roles.dto';
import { RolesService } from './roles.service';

type RoleRow = {
  id: string;
  key: string;
  name: string;
  scope: string;
  isSystem: boolean;
  version: number;
  permissions: { permissionKey: string }[];
};
const role = (r: RoleRow) => ({
  id: r.id,
  key: r.key,
  name: r.name,
  scope: r.scope,
  isSystem: r.isSystem,
  version: r.version,
  permissions: r.permissions.map((p) => p.permissionKey).sort(),
});

@ApiTags('roles')
@ApiBearerAuth()
@Controller()
export class RolesController {
  constructor(private readonly svc: RolesService) {}

  @Get('roles')
  @RequirePermissions('role:read')
  async list(@Tenant() ctx: TenantContext) {
    return { data: (await this.svc.list(ctx)).map(role) };
  }

  @Post('roles')
  @RequirePermissions('role:manage')
  async create(@Tenant() ctx: TenantContext, @Body() dto: CreateRoleDto) {
    return { data: role(await this.svc.create(ctx, dto)) };
  }

  @Patch('roles/:id')
  @RequirePermissions('role:manage')
  async update(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRoleDto) {
    return { data: role(await this.svc.update(ctx, id, dto)) };
  }

  @Get('permissions')
  @RequirePermissions('role:read')
  async permissions() {
    return { data: await this.svc.listPermissions() };
  }
}
