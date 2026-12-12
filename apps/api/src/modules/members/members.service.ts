import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@reos/db';
import { businessRule, conflict, forbidden, notFound } from '../../common/errors';
import { cursorArgs, toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { Mailer } from '../../infrastructure/mail/mailer';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from '../auth/password.service';
import { newOpaqueToken, sha256 } from '../auth/tokens';
import { assertNoEscalation } from '../roles/roles.service';
import { InviteMemberDto, MemberQuery, UpdateMemberDto } from './members.dto';

const INVITATION_TTL_MS = 7 * 86_400_000;
const OWNER_ROLE = 'org_owner';

const memberInclude = {
  user: { select: { id: true, email: true, fullName: true } },
  roles: { include: { role: { select: { key: true, name: true, permissions: { select: { permissionKey: true } } } } } },
} satisfies Prisma.MembershipInclude;

export type MemberRow = Prisma.MembershipGetPayload<{ include: typeof memberInclude }>;

@Injectable()
export class MembersService {
  private readonly logger = new Logger(MembersService.name);
  private readonly webOrigin: string;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly passwords: PasswordService,
    private readonly mailer: Mailer,
    config: ConfigService,
  ) {
    this.webOrigin = config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000';
  }

  async list(ctx: TenantContext, q: MemberQuery) {
    const where: Prisma.MembershipWhereInput = {
      organizationId: ctx.organizationId,
      status: q.status,
      ...(q.q
        ? { user: { OR: [{ fullName: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }] } }
        : {}),
    };
    const rows = await this.db.tenant(ctx, (tx) => tx.membership.findMany({ where, include: memberInclude, ...cursorArgs(q) }));
    return toPage(rows, q.limit, (r) => r);
  }

  async get(ctx: TenantContext, id: string) {
    const row = await this.db.tenant(ctx, (tx) =>
      tx.membership.findFirst({ where: { id, organizationId: ctx.organizationId }, include: memberInclude }),
    );
    if (!row) throw notFound('Member');
    return row;
  }

  async invite(ctx: TenantContext, dto: InviteMemberDto) {
    const email = dto.email.trim().toLowerCase();
    const token = newOpaqueToken();

    const member = await this.db.tenant(ctx, async (tx) => {
      const roles = await this.resolveRoles(tx, ctx, dto.roleKeys);
      if (dto.branchId) await this.assertBranch(tx, ctx, dto.branchId);

      const user =
        (await tx.user.findUnique({ where: { email } })) ?? (await tx.user.create({ data: { email, fullName: dto.fullName.trim() } }));

      const existing = await tx.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: user.id } });
      if (existing) throw conflict('ALREADY_MEMBER', `This person already has a ${existing.status.toLowerCase()} membership`);

      const membership = await tx.membership.create({
        data: {
          organizationId: ctx.organizationId,
          userId: user.id,
          status: 'INVITED',
          branchId: dto.branchId,
          employeeCode: dto.employeeCode,
          roles: { create: roles.map((r) => ({ roleId: r.id })) },
        },
        include: memberInclude,
      });
      await tx.invitation.create({
        data: {
          organizationId: ctx.organizationId,
          membershipId: membership.id,
          tokenHash: sha256(token),
          invitedById: ctx.userId,
          expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'member.invited',
        entityType: 'membership',
        entityId: membership.id,
        after: { email, roleKeys: dto.roleKeys, branchId: dto.branchId },
      });
      return membership;
    });

    // Sent after commit: a failed send never rolls back the invitation, and an invitation can be re-issued later.
    const link = `${this.webOrigin}/accept-invitation?token=${encodeURIComponent(token)}`;
    await this.mailer
      .send({
        to: email,
        subject: 'You have been invited to Real Estate OS',
        text: `Set your password to join: ${link}\nThis link expires in 7 days.`,
      })
      .catch((e) => this.logger.error(`Invitation email failed for membership ${member.id}`, e));
    return member;
  }

  /** Public: the invitee sets a password (new users) or confirms their existing one (users from other organizations). */
  async acceptInvitation(token: string, password: string, meta: { ip?: string; requestId?: string }) {
    const hash = sha256(token);
    const now = new Date();
    // Audited platform operation: the invitee has no tenant context yet.
    await this.db.platform(async (tx) => {
      const inv = await tx.invitation.findUnique({ where: { tokenHash: hash }, include: { membership: { include: { user: true } } } });
      if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt <= now || inv.membership.status !== 'INVITED') {
        throw businessRule('INVITATION_INVALID', 'This invitation is invalid or has expired');
      }
      const user = inv.membership.user;
      if (user.passwordHash) {
        if (!(await this.passwords.verify(user.passwordHash, password))) {
          throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Use your existing password to accept this invitation' });
        }
      } else {
        await tx.user.update({ where: { id: user.id }, data: { passwordHash: await this.passwords.hash(password) } });
      }
      const claimed = await tx.invitation.updateMany({ where: { id: inv.id, acceptedAt: null }, data: { acceptedAt: now } });
      if (claimed.count !== 1) throw businessRule('INVITATION_INVALID', 'This invitation is invalid or has expired');
      await tx.membership.update({ where: { id: inv.membershipId }, data: { status: 'ACTIVE', version: { increment: 1 } } });
      await this.audit.record(
        tx,
        { organizationId: inv.organizationId, userId: user.id, ...meta },
        {
          action: 'member.invitation_accepted',
          entityType: 'membership',
          entityId: inv.membershipId,
        },
      );
    });
  }

  async update(ctx: TenantContext, id: string, dto: UpdateMemberDto) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.loadForChange(tx, ctx, id);
      if (dto.branchId) await this.assertBranch(tx, ctx, dto.branchId);

      if (dto.roleKeys) {
        const roles = await this.resolveRoles(tx, ctx, dto.roleKeys);
        const wasOwner = before.roles.some((r) => r.role.key === OWNER_ROLE);
        if (wasOwner && !dto.roleKeys.includes(OWNER_ROLE)) await this.assertNotLastOwner(tx, ctx, before.id);
        await tx.membershipRole.deleteMany({ where: { organizationId: ctx.organizationId, membershipId: id } });
        await tx.membershipRole.createMany({
          data: roles.map((r) => ({ organizationId: ctx.organizationId, membershipId: id, roleId: r.id })),
        });
      }
      const after = await tx.membership.update({
        where: { id },
        data: { branchId: dto.branchId, employeeCode: dto.employeeCode, version: { increment: 1 } },
        include: memberInclude,
      });
      await this.audit.record(tx, ctx, {
        action: 'member.updated',
        entityType: 'membership',
        entityId: id,
        before: { roleKeys: before.roles.map((r) => r.role.key), branchId: before.branchId, employeeCode: before.employeeCode },
        after: dto,
      });
      return after;
    });
  }

  async deactivate(ctx: TenantContext, id: string) {
    if (id === ctx.membershipId) throw businessRule('CANNOT_DEACTIVATE_SELF', 'You cannot deactivate your own membership');
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.loadForChange(tx, ctx, id);
      if (before.status === 'DEACTIVATED') return before;
      if (before.roles.some((r) => r.role.key === OWNER_ROLE)) await this.assertNotLastOwner(tx, ctx, id);

      const after = await tx.membership.update({
        where: { id },
        data: { status: 'DEACTIVATED', version: { increment: 1 } },
        include: memberInclude,
      });
      await tx.invitation.updateMany({
        where: { organizationId: ctx.organizationId, membershipId: id, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.refreshToken.updateMany({
        where: { userId: before.userId, organizationId: ctx.organizationId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.record(tx, ctx, {
        action: 'member.deactivated',
        entityType: 'membership',
        entityId: id,
        before: { status: before.status },
        after: { status: 'DEACTIVATED' },
      });
      return after;
    });
  }

  /** Loads a member to change and refuses if they hold permissions the actor lacks (no acting above your level). */
  private async loadForChange(tx: Tx, ctx: TenantContext, id: string) {
    const m = await tx.membership.findFirst({ where: { id, organizationId: ctx.organizationId }, include: memberInclude });
    if (!m) throw notFound('Member');
    const theirs = m.roles.flatMap((r) => r.role.permissions.map((p) => p.permissionKey));
    try {
      assertNoEscalation(ctx, theirs);
    } catch {
      throw forbidden('You cannot change a member who holds permissions you do not have');
    }
    return m;
  }

  private async resolveRoles(tx: Tx, ctx: TenantContext, keys: string[]) {
    const roles = await tx.role.findMany({
      where: { organizationId: ctx.organizationId, key: { in: keys } },
      include: { permissions: true },
    });
    const unknown = keys.filter((k) => !roles.some((r) => r.key === k));
    if (unknown.length) throw businessRule('UNKNOWN_ROLE', `Unknown role: ${unknown.join(', ')}`);
    assertNoEscalation(
      ctx,
      roles.flatMap((r) => r.permissions.map((p) => p.permissionKey)),
    );
    return roles;
  }

  private async assertBranch(tx: Tx, ctx: TenantContext, branchId: string) {
    if (!(await tx.branch.findFirst({ where: { id: branchId, organizationId: ctx.organizationId } }))) {
      throw businessRule('INVALID_BRANCH', 'Branch does not exist in this organization');
    }
  }

  private async assertNotLastOwner(tx: Tx, ctx: TenantContext, membershipId: string) {
    // Serialize owner changes per organization so two concurrent removals cannot both pass the check.
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${ctx.organizationId}::uuid FOR UPDATE`;
    const otherOwners = await tx.membership.count({
      where: {
        organizationId: ctx.organizationId,
        status: 'ACTIVE',
        id: { not: membershipId },
        roles: { some: { role: { key: OWNER_ROLE } } },
      },
    });
    if (otherOwners === 0) throw businessRule('LAST_OWNER', 'An organization must keep at least one active owner');
  }
}
