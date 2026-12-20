import { DEFAULT_CAMPAIGN_CHANNELS, DEFAULT_CAMPAIGN_OBJECTIVES } from '@reos/db';
import type { Tx } from '../../infrastructure/prisma/prisma.service';

/**
 * Adds the default campaign channels and objectives an organization does not have yet (ADR 0034), after
 * its own entries. Never changes, re-enables or removes an entry, so an organization's edits stay. Runs
 * when an organization is provisioned and on every API start, inside the caller's transaction.
 */
export async function seedCampaignLists(tx: Tx, organizationId: string) {
  const channels = await tx.campaignChannel.count({ where: { organizationId } });
  const c = await tx.campaignChannel.createMany({
    data: DEFAULT_CAMPAIGN_CHANNELS.map((d, i) => ({ organizationId, key: d.key, label: d.label, position: channels + i })),
    skipDuplicates: true,
  });
  const objectives = await tx.campaignObjective.count({ where: { organizationId } });
  const o = await tx.campaignObjective.createMany({
    data: DEFAULT_CAMPAIGN_OBJECTIVES.map((d, i) => ({ organizationId, key: d.key, label: d.label, position: objectives + i })),
    skipDuplicates: true,
  });
  return { channels: c.count, objectives: o.count };
}
