import type { Prisma } from '@reos/db';
import type { TenantContext } from '../../common/tenant-context';
import type { Tx } from '../../infrastructure/prisma/prisma.service';
import { teamMemberIds } from '../leads/lead-scope';

/**
 * Which campaigns a member may see, from the widest data scope of their roles (ADR 0034):
 *
 * - ORGANIZATION: every campaign.
 * - COMPANY or BRANCH: the campaigns of the company their branch belongs to, and their own.
 * - TEAM: campaigns owned by them or anyone in their teams.
 * - OWN: campaigns they own or made.
 *
 * Like leads, a member with company or branch scope but no branch set sees only their own (the safe default).
 */
export async function campaignScopeWhere(tx: Tx, ctx: TenantContext): Promise<Prisma.CampaignWhereInput> {
  const own: Prisma.CampaignWhereInput = { OR: [{ ownerId: ctx.membershipId }, { createdById: ctx.membershipId }] };
  switch (ctx.scope) {
    case 'ORGANIZATION':
      return {};
    case 'COMPANY':
    case 'BRANCH': {
      const companyId = await memberCompanyId(tx, ctx);
      return companyId ? { OR: [{ companyId }, ...own.OR!] } : own;
    }
    case 'TEAM': {
      const ids = await teamMemberIds(tx, ctx);
      return { OR: [{ ownerId: { in: ids } }, { createdById: ctx.membershipId }] };
    }
    default:
      return own;
  }
}

/** The company of the member's branch, or null when no branch is set. */
export async function memberCompanyId(tx: Tx, ctx: TenantContext): Promise<string | null> {
  const me = await tx.membership.findFirst({
    where: { id: ctx.membershipId, organizationId: ctx.organizationId },
    select: { branch: { select: { companyId: true } } },
  });
  return me?.branch?.companyId ?? null;
}

/**
 * Members with Own scope (Marketing Executive) manage only their own drafts: they make campaigns for
 * themselves and edit them while in Draft, but do not start, pause or complete them, add ad ids or change
 * organization-wide marketing settings.
 */
export const ownDraftsOnly = (ctx: TenantContext) => ctx.scope === 'OWN';

/** Organization-wide marketing settings (matching order, channels, objectives) need company scope or wider. */
export const mayConfigureMarketing = (ctx: TenantContext) =>
  ctx.permissions.has('campaign:manage') && (ctx.scope === 'ORGANIZATION' || ctx.scope === 'COMPANY');
