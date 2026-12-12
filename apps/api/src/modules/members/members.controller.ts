import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public, RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { AcceptInvitationDto } from '../auth/auth.dto';
import { meta } from '../auth/auth.controller';
import { InviteMemberDto, MemberQuery, UpdateMemberDto } from './members.dto';
import { MemberRow, MembersService } from './members.service';

const member = (m: MemberRow) => ({
  id: m.id,
  status: m.status,
  employeeCode: m.employeeCode,
  branchId: m.branchId,
  user: m.user,
  roles: m.roles.map((r) => ({ key: r.role.key, name: r.role.name })),
  version: m.version,
  createdAt: m.createdAt,
});

@ApiTags('members')
@Controller()
export class MembersController {
  constructor(private readonly svc: MembersService) {}

  @ApiBearerAuth()
  @Get('members')
  @RequirePermissions('member:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: MemberQuery) {
    const page = await this.svc.list(ctx, q);
    return { data: page.data.map(member), page: page.page };
  }

  @ApiBearerAuth()
  @Get('members/:id')
  @RequirePermissions('member:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: member(await this.svc.get(ctx, id)) };
  }

  @ApiBearerAuth()
  @Post('members')
  @RequirePermissions('member:manage')
  async invite(@Tenant() ctx: TenantContext, @Body() dto: InviteMemberDto) {
    return { data: member(await this.svc.invite(ctx, dto)) };
  }

  @ApiBearerAuth()
  @Patch('members/:id')
  @RequirePermissions('member:manage')
  async update(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateMemberDto) {
    return { data: member(await this.svc.update(ctx, id, dto)) };
  }

  @ApiBearerAuth()
  @Post('members/:id/deactivate')
  @HttpCode(200)
  @RequirePermissions('member:manage')
  async deactivate(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: member(await this.svc.deactivate(ctx, id)) };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('invitations/accept')
  @HttpCode(204)
  async accept(@Body() dto: AcceptInvitationDto, @Req() req: Request) {
    await this.svc.acceptInvitation(dto.token, dto.password, meta(req));
  }
}
