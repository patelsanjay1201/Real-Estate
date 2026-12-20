import { Prisma } from '@reos/db';
import type { TenantContext } from '../../common/tenant-context';
import type { Tx } from '../../infrastructure/prisma/prisma.service';

/**
 * Which leads a member may see and act on, from the widest data scope of their roles:
 *
 * - ORGANIZATION: every lead.
 * - COMPANY: leads owned by members of any branch of the member's company, plus
 *   leads (including unassigned ones) for that company's projects.
 * - BRANCH: leads owned by members of the member's branch.
 * - TEAM: leads owned by the member or by anyone in a team they belong to or manage.
 * - OWN: leads the member owns.
 *
 * A member with BRANCH or COMPANY scope but no branch set falls back to OWN: the
 * safe default is to show less, never more (see docs/known-issues.md).
 */
export async function leadScopeWhere(tx: Tx, ctx: TenantContext): Promise<Prisma.LeadWhereInput> {
  const own: Prisma.LeadWhereInput = { ownerId: ctx.membershipId };
  switch (ctx.scope) {
    case 'ORGANIZATION':
      return {};
    case 'TEAM': {
      const ids = await teamMemberIds(tx, ctx);
      return { ownerId: { in: ids } };
    }
    case 'BRANCH':
    case 'COMPANY': {
      const me = await tx.membership.findFirst({
        where: { id: ctx.membershipId, organizationId: ctx.organizationId },
        select: { branchId: true, branch: { select: { companyId: true } } },
      });
      if (!me?.branchId || !me.branch) return own;
      if (ctx.scope === 'BRANCH') {
        const ids = await memberIds(tx, ctx, { branchId: me.branchId });
        return { OR: [own, { ownerId: { in: ids } }] };
      }
      const companyId = me.branch.companyId;
      const ids = await memberIds(tx, ctx, { branch: { companyId } });
      return { OR: [own, { ownerId: { in: ids } }, { project: { companyId } }] };
    }
    default:
      return own;
  }
}

/** Members a lead may be assigned to by this member: the same scope, applied to people. */
export async function assignableMemberIds(tx: Tx, ctx: TenantContext): Promise<string[] | 'any'> {
  switch (ctx.scope) {
    case 'ORGANIZATION':
      return 'any';
    case 'TEAM':
      return teamMemberIds(tx, ctx);
    case 'BRANCH':
    case 'COMPANY': {
      const me = await tx.membership.findFirst({
        where: { id: ctx.membershipId, organizationId: ctx.organizationId },
        select: { branchId: true, branch: { select: { companyId: true } } },
      });
      if (!me?.branchId || !me.branch) return [ctx.membershipId];
      return ctx.scope === 'BRANCH'
        ? memberIds(tx, ctx, { branchId: me.branchId })
        : memberIds(tx, ctx, { branch: { companyId: me.branch.companyId } });
    }
    default:
      return [ctx.membershipId];
  }
}

export async function teamMemberIds(tx: Tx, ctx: TenantContext): Promise<string[]> {
  const teams = await tx.team.findMany({
    where: {
      organizationId: ctx.organizationId,
      OR: [{ managerId: ctx.membershipId }, { members: { some: { membershipId: ctx.membershipId } } }],
    },
    select: { members: { select: { membershipId: true } } },
  });
  return [...new Set([ctx.membershipId, ...teams.flatMap((t) => t.members.map((m) => m.membershipId))])];
}

async function memberIds(tx: Tx, ctx: TenantContext, where: Prisma.MembershipWhereInput): Promise<string[]> {
  const rows = await tx.membership.findMany({ where: { organizationId: ctx.organizationId, ...where }, select: { id: true } });
  return [...new Set([ctx.membershipId, ...rows.map((r) => r.id)])];
}
