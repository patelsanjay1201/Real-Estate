/**
 * Makes campaign records from an organization's old free-text campaign names and links their leads'
 * touches to them (ADR 0034). Run the touch backfill first.
 *   pnpm --filter @reos/api backfill:campaigns -- --org acme
 * Safe to run again: it only links touches that have no campaign yet, and never changes a lead. Audited.
 */
import '../load-env'; // must stay first: see load-env.ts
import { NestFactory } from '@nestjs/core';
import { parseArgs } from 'node:util';
import { AppModule } from '../app.module';
import { PrismaService } from '../infrastructure/prisma/prisma.service';
import { CampaignBackfillService } from '../modules/campaigns/campaign-backfill.service';

async function run() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: { org: { type: 'string' } },
  });
  if (!values.org) throw new Error('Required: --org <organization slug>');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  // Finding the organization by slug reads across tenants; the backfill itself runs inside that tenant and is audited.
  const org = await app
    .get(PrismaService)
    .platform((tx) => tx.organization.findUnique({ where: { slug: values.org }, select: { id: true, slug: true } }));
  if (!org) throw new Error(`No organization with slug ${values.org}`);
  const r = await app.get(CampaignBackfillService).run(org.id);
  console.log(
    `Organization ${org.slug}: ${r.campaignsCreated} campaigns imported, ${r.campaignsReused} existing campaigns used, ` +
      `${r.touchesLinked} touches linked, ${r.touchesSkipped} skipped (no company)`,
  );
  await app.close();
}

run().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
