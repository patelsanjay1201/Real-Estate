import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DEFAULT_PIPELINE, PERMISSIONS, SYSTEM_ROLES } from '@reos/db';
import { seedCampaignLists } from '../campaigns/campaign-lists';
import { conflict } from '../../common/errors';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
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
export class ProvisioningService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProvisioningService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly passwords: PasswordService,
  ) {}

  /** On every start: the permission catalog and every organization's system roles match the code. */
  async onApplicationBootstrap() {
    await this.syncSystemRoles();
    await this.seedMissingPipelines();
  }

  /** Gives every organization without a pipeline the default one. Never changes a configured pipeline. */
  async seedMissingPipelines() {
    await this.db.platform(async (tx) => {
      const orgs = await tx.organization.findMany({ where: { pipelineStages: { none: {} } }, select: { id: true } });
      for (const org of orgs) {
        await this.seedPipeline(tx, org.id);
      await seedCampaignLists(tx, org.id);
        this.logger.log(`Seeded default pipeline in ${org.id}`);
      }
    });
  }

  private async seedPipeline(tx: Tx, organizationId: string) {
    const ids = new Map<string, string>();
    for (const [position, def] of DEFAULT_PIPELINE.entries()) {
      const stage = await tx.pipelineStage.create({
        data: {
          organizationId,
          key: def.key,
          name: def.name,
          position,
          category: def.category,
          systemControlled: def.systemControlled ?? false,
          requiredFields: def.requiredFields ?? [],
        },
      });
      ids.set(def.key, stage.id);
    }
    await tx.pipelineTransition.createMany({
      data: DEFAULT_PIPELINE.flatMap((def) =>
        (def.next ?? []).map((to) => ({ organizationId, fromStageId: ids.get(def.key)!, toStageId: ids.get(to)! })),
      ),
    });
    await this.audit.record(
      tx,
      { organizationId },
      { action: 'pipeline.seeded', entityType: 'organization', entityId: organizationId, after: { stages: DEFAULT_PIPELINE.length } },
      'SYSTEM',
    );
  }

  /**
   * Idempotent. Adds missing system roles and sets each system role's permissions to
   * the catalog definition, writing an audit record for every role it changes.
   */
  async syncSystemRoles() {
    await this.syncPermissions();
    await this.db.platform(async (tx) => {
      const orgs = await tx.organization.findMany({ select: { id: true } });
      for (const org of orgs) {
        const lists = await seedCampaignLists(tx, org.id);
        if (lists.channels || lists.objectives) {
          await this.audit.record(
            tx,
            { organizationId: org.id },
            { action: 'campaign_lists.seeded', entityType: 'organization', entityId: org.id, after: lists },
            'SYSTEM',
          );
        }
        for (const def of SYSTEM_ROLES) {
          const role =
            (await tx.role.findUnique({
              where: { organizationId_key: { organizationId: org.id, key: def.key } },
              include: { permissions: true },
            })) ??
            (await tx.role.create({
              data: { organizationId: org.id, key: def.key, name: def.name, scope: def.scope, isSystem: true },
              include: { permissions: true },
            }));
          const have = new Set(role.permissions.map((p) => p.permissionKey));
          const want = new Set<string>(def.permissions);
          const add = [...want].filter((k) => !have.has(k));
          const remove = [...have].filter((k) => !want.has(k));
          if (!add.length && !remove.length) continue;
          if (remove.length)
            await tx.rolePermission.deleteMany({ where: { organizationId: org.id, roleId: role.id, permissionKey: { in: remove } } });
          if (add.length)
            await tx.rolePermission.createMany({
              data: add.map((permissionKey) => ({ organizationId: org.id, roleId: role.id, permissionKey })),
            });
          await this.audit.record(
            tx,
            { organizationId: org.id },
            { action: 'role.system_synced', entityType: 'role', entityId: role.id, after: { add, remove } },
            'SYSTEM',
          );
          this.logger.log(`Synced system role ${def.key} in ${org.id}: +${add.length} -${remove.length}`);
        }
      }
    });
  }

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
      await this.seedPipeline(tx, org.id);
      await seedCampaignLists(tx, org.id);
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
