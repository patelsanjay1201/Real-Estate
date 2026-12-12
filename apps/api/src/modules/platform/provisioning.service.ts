import { Injectable } from '@nestjs/common';
import { PERMISSIONS, SYSTEM_ROLES } from '@reos/db';
import { conflict } from '../../common/errors';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from '../auth/password.service';

export interface ProvisionOrganizationInput {
  name: string;
  slug: string;
  timezone?: string;
  currency?: string;
  owner: { email: string; fullName: string; password?: string };
}

/**
 * Creates a tenant: organization, system roles and its first owner.
 * A platform operation (RLS bypass), so it is only reachable from the CLI and
 * tests, never from a tenant-facing endpoint, and it always writes an audit record.
 */
@Injectable()
export class ProvisioningService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly passwords: PasswordService,
  ) {}

  /** Idempotent: brings the global permission catalog in line with code. */
  async syncPermissions() {
    await this.db.global(async (tx) => {
      for (const [key, description] of Object.entries(PERMISSIONS)) {
        await tx.permission.upsert({ where: { key }, create: { key, description }, update: { description } });
      }
    });
  }

  async provisionOrganization(input: ProvisionOrganizationInput) {
    await this.syncPermissions();
    const email = input.owner.email.trim().toLowerCase();
    const passwordHash = input.owner.password ? await this.passwords.hash(input.owner.password) : undefined;

    return this.db.platform(async (tx) => {
      if (await tx.organization.findUnique({ where: { slug: input.slug } })) throw conflict('SLUG_TAKEN', `Slug ${input.slug} is taken`);
      const org = await tx.organization.create({
        data: { name: input.name, slug: input.slug, timezone: input.timezone, currency: input.currency },
      });
      const roles = new Map<string, string>();
      for (const def of SYSTEM_ROLES) {
        const role = await tx.role.create({
          data: {
            organizationId: org.id,
            key: def.key,
            name: def.name,
            scope: def.scope,
            isSystem: true,
            permissions: { create: def.permissions.map((permissionKey) => ({ permissionKey })) },
          },
        });
        roles.set(def.key, role.id);
      }
      const existing = await tx.user.findUnique({ where: { email } });
      const user = existing ?? (await tx.user.create({ data: { email, fullName: input.owner.fullName, passwordHash } }));
      if (existing && passwordHash && !existing.passwordHash) {
        await tx.user.update({ where: { id: existing.id }, data: { passwordHash } });
      }
      const membership = await tx.membership.create({
        data: {
          organizationId: org.id,
          userId: user.id,
          status: 'ACTIVE',
          roles: { create: [{ roleId: roles.get('org_owner')! }] },
        },
      });
      await this.audit.record(
        tx,
        { organizationId: org.id },
        {
          action: 'organization.provisioned',
          entityType: 'organization',
          entityId: org.id,
          after: { name: org.name, slug: org.slug, ownerEmail: email },
        },
        'SYSTEM',
      );
      return { organization: org, owner: user, membership };
    });
  }
}
