import type { Prisma } from '@reos/db';

export const LEAD_INCLUDE = {
  contact: true,
  stage: { select: { id: true, key: true, name: true, category: true } },
  owner: { select: { id: true, user: { select: { fullName: true } } } },
  project: { select: { id: true, name: true } },
  preferredUnitType: { select: { id: true, name: true } },
} satisfies Prisma.LeadInclude;
export type LeadRow = Prisma.LeadGetPayload<{ include: typeof LEAD_INCLUDE }>;
