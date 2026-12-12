import type { LeadSource } from '@reos/db';
import type { Tx } from '../../infrastructure/prisma/prisma.service';

export interface RuleAssignment {
  memberId: string;
  memberName: string;
  ruleId: string;
  ruleName: string;
}

/** Members who can take a lead: active, and holding a role that can work leads. */
export function eligibleMemberWhere(organizationId: string, ids: string[]) {
  return {
    organizationId,
    id: { in: ids },
    status: 'ACTIVE' as const,
    roles: { some: { role: { permissions: { some: { permissionKey: 'lead:update' } } } } },
  };
}

/**
 * Picks the owner for a lead that arrives without one. Active rules are tried in position order;
 * the first whose filters match and that has at least one eligible member wins. Members who left,
 * were suspended or lost the right to work leads are skipped, so a stale pool never strands a lead.
 *
 * The rule row is locked for the rest of the transaction, so simultaneous leads take turns in
 * strict order and two leads never see the same "last member".
 */
export async function assignByRules(
  tx: Tx,
  organizationId: string,
  lead: { source: LeadSource; projectId: string | null },
  /** Members who must not get it, such as the owner who missed the response deadline. */
  exclude: string[] = [],
): Promise<RuleAssignment | null> {
  const rules = await tx.assignmentRule.findMany({
    where: { organizationId, active: true },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: { id: true, sources: true, projectId: true },
  });
  for (const candidate of rules) {
    if (candidate.sources.length && !candidate.sources.includes(lead.source)) continue;
    if (candidate.projectId && candidate.projectId !== lead.projectId) continue;

    await tx.$queryRaw`SELECT id FROM assignment_rules WHERE id = ${candidate.id}::uuid FOR UPDATE`;
    const rule = await tx.assignmentRule.findFirst({
      where: { id: candidate.id, organizationId, active: true },
      include: { members: { orderBy: { position: 'asc' } } },
    });
    if (!rule) continue; // switched off or deleted while we waited for the lock

    const pool = rule.members.map((m) => m.membershipId);
    const eligible = new Set(
      (await tx.membership.findMany({ where: eligibleMemberWhere(organizationId, pool), select: { id: true } }))
        .map((m) => m.id)
        .filter((id) => !exclude.includes(id)),
    );
    if (!eligible.size) continue;

    // Turn order starts right after whoever got the previous lead.
    const start = rule.lastMemberId ? pool.indexOf(rule.lastMemberId) + 1 : 0;
    const order = [...pool.slice(start), ...pool.slice(0, start)].filter((id) => eligible.has(id));

    let chosen = order[0];
    if (rule.method === 'LEAST_LOADED') {
      const loads = await tx.lead.groupBy({
        by: ['ownerId'],
        where: { organizationId, ownerId: { in: order }, stage: { category: 'OPEN' } },
        _count: { _all: true },
      });
      const load = new Map(loads.map((l) => [l.ownerId, l._count._all]));
      for (const id of order) if ((load.get(id) ?? 0) < (load.get(chosen) ?? 0)) chosen = id;
    }

    await tx.assignmentRule.update({
      where: { id: rule.id },
      data: { lastMemberId: chosen, assignedCount: { increment: 1 }, lastAssignedAt: new Date() },
    });
    const member = await tx.membership.findUniqueOrThrow({ where: { id: chosen }, select: { user: { select: { fullName: true } } } });
    return { memberId: chosen, memberName: member.user.fullName, ruleId: rule.id, ruleName: rule.name };
  }
  return null;
}
