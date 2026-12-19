/**
 * Creates an organization and its first owner.
 *   pnpm --filter @reos/api provision -- --name "Acme Developers" --slug acme --owner-email a@b.com --owner-name "A B"
 * The owner password is read from OWNER_PASSWORD (never from argv, which shows in process lists).
 */
import '../load-env'; // must stay first: see load-env.ts
import { NestFactory } from '@nestjs/core';
import { parseArgs } from 'node:util';
import { AppModule } from '../app.module';
import { ProvisioningService } from '../modules/platform/provisioning.service';

async function run() {
  const { values } = parseArgs({
    // pnpm passes a literal "--" through (`pnpm --filter @reos/api provision -- --name ...`)
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: {
      name: { type: 'string' },
      slug: { type: 'string' },
      'owner-email': { type: 'string' },
      'owner-name': { type: 'string' },
      timezone: { type: 'string' },
      currency: { type: 'string' },
    },
  });
  if (!values.name || !values.slug || !values['owner-email'] || !values['owner-name']) {
    throw new Error('Required: --name --slug --owner-email --owner-name');
  }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const result = await app.get(ProvisioningService).provisionOrganization({
    name: values.name,
    slug: values.slug,
    timezone: values.timezone,
    currency: values.currency,
    owner: { email: values['owner-email'], fullName: values['owner-name'], password: process.env.OWNER_PASSWORD },
  });
  console.log(`Organization ${result.organization.slug} (${result.organization.id}) created; owner ${result.owner.email}`);
  await app.close();
}

run().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
