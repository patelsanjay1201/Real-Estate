import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma, PrismaClient } from '@reos/db';
import Redis from 'ioredis';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { Mailer, OutboundEmail } from '../src/infrastructure/mail/mailer';
import { ProvisioningService } from '../src/modules/platform/provisioning.service';

/** Captures outgoing email so tests can follow invitation links. */
export class CapturingMailer extends Mailer {
  sent: OutboundEmail[] = [];
  async send(mail: OutboundEmail) {
    this.sent.push(mail);
    return { delivered: true };
  }
  tokenFor(email: string): string {
    const mail = [...this.sent].reverse().find((m) => m.to === email);
    const match = mail?.text.match(/token=([^\s&]+)/);
    if (!match) throw new Error(`No invitation email for ${email}`);
    return decodeURIComponent(match[1]);
  }
}

export const PASSWORD = 'correct-horse-battery-staple';

export interface TestApp {
  app: INestApplication;
  http: () => ReturnType<typeof request>;
  owner: PrismaClient; // migration-owner connection: test setup and assertions only
  provision: ProvisioningService;
  mail: CapturingMailer;
  close: () => Promise<void>;
}

export async function createTestApp(): Promise<TestApp> {
  const mail = new CapturingMailer();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(Mailer)
    .useValue(mail)
    .compile();
  const app = moduleRef.createNestApplication({ logger: false, rawBody: true });
  configureApp(app);
  await app.init();
  const owner = new PrismaClient({ datasourceUrl: process.env.TEST_OWNER_DATABASE_URL });
  return {
    app,
    http: () => request(app.getHttpServer()),
    owner,
    provision: app.get(ProvisioningService),
    mail,
    close: async () => {
      await owner.$disconnect();
      await app.close();
    },
  };
}

/** Empties every tenant table and the rate-limit store. Runs as the owner role (TRUNCATE is not granted to the app). */
export async function resetDatabase(t: TestApp) {
  await t.owner.$executeRawUnsafe(
    'TRUNCATE ticket_attachments, ticket_messages, tickets, ticket_category_routes, ticket_sla_targets, partner_commissions, partner_lead_registrations, partner_sessions, partner_login_codes, partner_users, channel_partners, social_post_targets, social_post_media, social_posts, social_account_posters, social_account_projects, social_accounts, media_assets, compliance_rules, festival_days, social_settings, campaign_external_refs, marketing_settings, notification_emails, notifications, approval_rules, lead_touches, campaigns, campaign_channels, campaign_objectives, workflow_step_runs, workflow_runs, workflow_versions, workflows, domain_events, lead_predictions, lead_score_models, assistant_messages, assistant_conversations, portal_sessions, portal_login_codes, portal_accounts, refunds, payments, installments, payment_plans, documents, onboarding_steps, onboarding_checklists, onboarding_step_templates, bookings, site_visits, ai_suggestions, calls, messages, meta_lead_events, assignment_rule_members, assignment_rules, lead_imports, lead_intakes, intake_sources, tasks, lead_activities, leads, pipeline_transitions, pipeline_stages, contacts, price_list_items, price_lists, unit_holds, units, unit_types, towers, projects, audit_logs, invitations, password_reset_tokens, mfa_codes, mfa_recovery_codes, refresh_tokens, membership_roles, role_permissions, roles, team_members, teams, departments, branches, companies, memberships, users, organizations CASCADE',
  );
  const redis = new Redis(process.env.REDIS_URL!);
  await redis.flushdb();
  await redis.quit();
}

/** Clears only the rate-limit store, for suites that sign in many members between resets. */
export async function resetRateLimits() {
  const redis = new Redis(process.env.REDIS_URL!);
  await redis.flushdb();
  await redis.quit();
}

let seq = 0;
/** Provisions an organization with an owner who can sign in. */
export async function newOrg(t: TestApp, slug?: string) {
  const s = slug ?? `org-${++seq}-${Date.now() % 100000}`;
  const email = `owner@${s}.test`;
  const { organization, membership } = await t.provision.provisionOrganization({
    name: `Org ${s}`,
    slug: s,
    owner: { email, fullName: `Owner ${s}`, password: PASSWORD },
  });
  const token = await login(t, email, PASSWORD, s);
  return { org: organization, ownerMembershipId: membership.id, ownerEmail: email, token };
}

export async function login(t: TestApp, email: string, password = PASSWORD, organizationSlug?: string): Promise<string> {
  const res = await t.http().post('/api/v1/auth/login').send({ email, password, organizationSlug }).expect(200);
  return res.body.accessToken as string;
}

/** Invites a member with the given roles, accepts the invitation and signs them in. */
export async function addMember(t: TestApp, ownerToken: string, orgSlug: string, roleKeys: string[], email: string) {
  const res = await t
    .http()
    .post('/api/v1/members')
    .auth(ownerToken, { type: 'bearer' })
    .send({ email, fullName: email.split('@')[0], roleKeys })
    .expect(201);
  const membershipId = res.body.data.id as string;
  await t
    .http()
    .post('/api/v1/invitations/accept')
    .send({ token: t.mail.tokenFor(email), password: PASSWORD })
    .expect(204);
  return { membershipId, token: await login(t, email, PASSWORD, orgSlug) };
}

/** Owner connection with row-level security bypassed, for test setup and assertions only. */
export function ownerTx<T>(t: TestApp, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return t.owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.rls_bypass', 'on', true)`;
    return fn(tx);
  });
}
