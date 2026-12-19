import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Branch, Company, Department, Organization, Team } from '@reos/db';
import { RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { MfaService } from '../auth/mfa/mfa.service';
import * as D from './organization.dto';
import { OrganizationService } from './organization.service';

const org = (o: Organization) => ({
  id: o.id,
  name: o.name,
  slug: o.slug,
  timezone: o.timezone,
  currency: o.currency,
  status: o.status,
  responseSla: {
    responseMinutes: o.slaResponseMinutes,
    escalateMinutes: o.slaEscalateMinutes,
    autoReassign: o.slaAutoReassign,
    workdayStartMinute: o.workdayStartMinute,
    workdayEndMinute: o.workdayEndMinute,
  },
  followUps: {
    whatsappReplyMinutes: o.followUpReplyMinutes,
    afterAgentCallMinutes: o.followUpCallMinutes,
  },
});
const company = (c: Company) => ({ id: c.id, name: c.name, reraNumber: c.reraNumber, version: c.version });
const branch = (b: Branch) => ({ id: b.id, companyId: b.companyId, name: b.name, city: b.city, version: b.version });
const department = (d: Department) => ({ id: d.id, branchId: d.branchId, name: d.name, version: d.version });
const team = (t: Team & { manager?: { user: { fullName: string } } | null }) => ({
  id: t.id,
  departmentId: t.departmentId,
  name: t.name,
  managerId: t.managerId,
  // F-18: the manager decides what a team-scoped role sees, so lists show who it is.
  ...(t.manager !== undefined ? { managerName: t.manager?.user.fullName ?? null } : {}),
  version: t.version,
});

@ApiTags('organization')
@ApiBearerAuth()
@Controller()
export class OrganizationController {
  constructor(
    private readonly svc: OrganizationService,
    private readonly mfa: MfaService,
  ) {}

  @Get('organization')
  @RequirePermissions('org:read')
  async get(@Tenant() ctx: TenantContext) {
    return { data: org(await this.svc.getOrganization(ctx)) };
  }
  @Patch('organization')
  @RequirePermissions('org:update')
  async update(@Tenant() ctx: TenantContext, @Body() dto: D.UpdateOrganizationDto) {
    return { data: org(await this.svc.updateOrganization(ctx, dto)) };
  }

  /** Two-step sign-in: which methods members may use and which roles must use one. */
  @Get('organization/security')
  @RequirePermissions('org:read')
  async security(@Tenant() ctx: TenantContext) {
    return { data: await this.mfa.orgSettings(ctx) };
  }
  @Patch('organization/security')
  @RequirePermissions('org:update')
  async updateSecurity(@Tenant() ctx: TenantContext, @Body() dto: D.UpdateSecuritySettingsDto) {
    return { data: await this.mfa.updateOrgSettings(ctx, dto) };
  }

  @Get('companies')
  @RequirePermissions('org:read')
  async companies(@Tenant() ctx: TenantContext) {
    return { data: (await this.svc.listCompanies(ctx)).map(company) };
  }
  @Post('companies')
  @RequirePermissions('org:update')
  async createCompany(@Tenant() ctx: TenantContext, @Body() dto: D.CreateCompanyDto) {
    return { data: company(await this.svc.createCompany(ctx, dto)) };
  }
  @Patch('companies/:id')
  @RequirePermissions('org:update')
  async updateCompany(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.UpdateCompanyDto) {
    return { data: company(await this.svc.updateCompany(ctx, id, dto)) };
  }

  @Get('branches')
  @RequirePermissions('org:read')
  async branches(@Tenant() ctx: TenantContext, @Query() q: D.ParentFilter) {
    return { data: (await this.svc.listBranches(ctx, q.parentId)).map(branch) };
  }
  @Post('branches')
  @RequirePermissions('org:update')
  async createBranch(@Tenant() ctx: TenantContext, @Body() dto: D.CreateBranchDto) {
    return { data: branch(await this.svc.createBranch(ctx, dto)) };
  }
  @Patch('branches/:id')
  @RequirePermissions('org:update')
  async updateBranch(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.UpdateBranchDto) {
    return { data: branch(await this.svc.updateBranch(ctx, id, dto)) };
  }

  @Get('departments')
  @RequirePermissions('org:read')
  async departments(@Tenant() ctx: TenantContext, @Query() q: D.ParentFilter) {
    return { data: (await this.svc.listDepartments(ctx, q.parentId)).map(department) };
  }
  @Post('departments')
  @RequirePermissions('org:update')
  async createDepartment(@Tenant() ctx: TenantContext, @Body() dto: D.CreateDepartmentDto) {
    return { data: department(await this.svc.createDepartment(ctx, dto)) };
  }
  @Patch('departments/:id')
  @RequirePermissions('org:update')
  async updateDepartment(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.UpdateDepartmentDto) {
    return { data: department(await this.svc.updateDepartment(ctx, id, dto)) };
  }

  @Get('teams')
  @RequirePermissions('org:read')
  async teams(@Tenant() ctx: TenantContext, @Query() q: D.ParentFilter) {
    return { data: (await this.svc.listTeams(ctx, q.parentId)).map(team) };
  }
  @Post('teams')
  @RequirePermissions('org:update')
  async createTeam(@Tenant() ctx: TenantContext, @Body() dto: D.CreateTeamDto) {
    return { data: team(await this.svc.createTeam(ctx, dto)) };
  }
  @Patch('teams/:id')
  @RequirePermissions('org:update')
  async updateTeam(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.UpdateTeamDto) {
    return { data: team(await this.svc.updateTeam(ctx, id, dto)) };
  }

  @Get('teams/:id/members')
  @RequirePermissions('org:read')
  async teamMembers(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const rows = await this.svc.listTeamMembers(ctx, id);
    return {
      data: rows.map((r) => ({ membershipId: r.membershipId, fullName: r.membership.user.fullName, email: r.membership.user.email })),
    };
  }
  @Post('teams/:id/members')
  @HttpCode(204)
  @RequirePermissions('org:update')
  async addTeamMember(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.TeamMemberDto) {
    await this.svc.addTeamMember(ctx, id, dto.membershipId);
  }
  @Delete('teams/:id/members/:membershipId')
  @HttpCode(204)
  @RequirePermissions('org:update')
  async removeTeamMember(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
  ) {
    await this.svc.removeTeamMember(ctx, id, membershipId);
  }
}
