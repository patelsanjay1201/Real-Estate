import { Injectable } from '@nestjs/common';
import type { PermissionKey } from '@reos/db';
import { businessRule, forbidden, notFound } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CreateRoleDto, UpdateRoleDto } from './roles.dto';

const withPerms = { permissions: { select: { permissionKey: true } } } as const;

/** Nobody can hand out a permission they do not hold themselves. */
export function assertNoEscalation(ctx: TenantContext, granted: Iterable<string>) {
  const missing = [...granted].filter((p) => !ctx.permissions.has(p as PermissionKey));
  if (missing.length) throw forbidden(`You cannot grant permissions you do not hold: ${missing.join(', ')}`);
}

@Injectable()
export class RolesService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(ctx: TenantContext) {
    return this.db.tenant(ctx, (tx) =>
      tx.role.findMany({ where: { organizationId: ctx.organizationId }, include: withPerms, orderBy: { name: 'asc' } }),
    );
  }

  listPermissions() {
    return this.db.global((tx) => tx.permission.findMany({ orderBy: { key: 'asc' } }));
  }

  create(ctx: TenantContext, dto: CreateRoleDto) {
    assertNoEscalation(ctx, dto.permissions);
    return this.db.tenant(ctx, async (tx) => {
      const role = await tx.role.create({
        data: {
          organizationId: ctx.organizationId,
          key: dto.key,
          name: dto.name,
          scope: dto.scope,
          permissions: { create: dto.permissions.map((permissionKey) => ({ permissionKey })) },
        },
        include: withPerms,
      });
      await this.audit.record(tx, ctx, { action: 'role.created', entityType: 'role', entityId: role.id, after: dto });
      return role;
    });
  }

  update(ctx: TenantContext, id: string, dto: UpdateRoleDto) {
    if (dto.permissions) assertNoEscalation(ctx, dto.permissions);
    return this.db.tenant(ctx, async (tx) => {
      const before = await tx.role.findFirst({ where: { id, organizationId: ctx.organizationId }, include: withPerms });
      if (!before) throw notFound('Role');
      if (before.isSystem && (dto.permissions || dto.scope)) {
        throw businessRule('SYSTEM_ROLE_LOCKED', 'Permissions and scope of system roles cannot be changed; create a custom role instead');
      }
      if (dto.permissions) {
        await tx.rolePermission.deleteMany({ where: { organizationId: ctx.organizationId, roleId: id } });
        await tx.rolePermission.createMany({
          data: dto.permissions.map((permissionKey) => ({ organizationId: ctx.organizationId, roleId: id, permissionKey })),
        });
      }
      const after = await tx.role.update({
        where: { id },
        data: { name: dto.name, scope: dto.scope, version: { increment: 1 } },
        include: withPerms,
      });
      await this.audit.record(tx, ctx, {
        action: 'role.updated',
        entityType: 'role',
        entityId: id,
        before: { name: before.name, scope: before.scope, permissions: before.permissions.map((p) => p.permissionKey) },
        after: dto,
      });
      return after;
    });
  }
}
