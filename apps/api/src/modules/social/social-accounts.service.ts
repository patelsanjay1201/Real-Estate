import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type SocialAccount, type SocialPlatform } from '@reos/db';
import type Redis from 'ioredis';
import { randomBytes, randomUUID } from 'node:crypto';
import { businessRule, forbidden, notFound } from '../../common/errors';
import { uuidv7 } from '../../common/uuid';
import type { TenantContext } from '../../common/tenant-context';
import { MetaGraphError, type GrantedPage } from '../../infrastructure/meta/meta-graph';
import { SimulatedSocialGraph } from '../../infrastructure/meta/simulated-social-graph';
import { SocialGraph } from '../../infrastructure/meta/social-graph';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { REDIS } from '../../infrastructure/redis/redis.module';
import { SecretBox } from '../../infrastructure/secrets/secret-box';
import { AuditService } from '../audit/audit.service';
import * as D from './social.dto';
import { accountSecretContext, holdQueuedTargets, membersWith, notifyMany, socialNotConnected } from './social-common';

export const ACCOUNT_INCLUDE = {
  connectedBy: { select: { id: true, user: { select: { fullName: true } } } },
  projects: { select: { project: { select: { id: true, name: true } } } },
  posters: { select: { member: { select: { id: true, user: { select: { fullName: true } } } } } },
} satisfies Prisma.SocialAccountInclude;
export type AccountRow = Prisma.SocialAccountGetPayload<{ include: typeof ACCOUNT_INCLUDE }>;

/** The permission each platform needs to publish; without it the account needs reconnecting. */
export const PUBLISH_SCOPE: Record<SocialPlatform, string> = {
  FACEBOOK_PAGE: 'pages_manage_posts',
  INSTAGRAM: 'instagram_content_publish',
};

const STATE_TTL_S = 10 * 60;
const SELECTION_TTL_S = 15 * 60;
const stateKey = (s: string) => `social:fb-login:state:${s}`;
const selectionKey = (id: string) => `social:fb-login:selection:${id}`;

interface Selection {
  organizationId: string;
  membershipId: string;
  facebookUserId: string | null;
  scopes: string[];
  pages: GrantedPage[];
}

/**
 * Facebook Pages and Instagram professional accounts (ADR 0035). Facebook Login runs with a server-side
 * code exchange: the browser only ever carries the code, and the Page tokens it yields are sealed with
 * SECRETS_KEY before they reach the database. What the admin may choose from waits in Redis, sealed and
 * bound to them, for 15 minutes.
 */
@Injectable()
export class SocialAccountsService {
  private readonly logger = new Logger('SocialAccounts');

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly graph: SocialGraph,
    private readonly secrets: SecretBox,
    private readonly config: ConfigService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** What the connected-accounts page shows about the server's setup, step by step. */
  setup() {
    const publicUrl = this.config.get<string>('PUBLIC_API_URL') ?? null;
    return {
      provider: this.graph.simulated ? 'simulator' : this.graph.socialConfigured ? 'graph' : 'none',
      simulated: this.graph.simulated,
      connected: this.graph.socialConfigured,
      facebookLogin: this.graph.loginConfigured,
      secretsConfigured: this.secrets.configured,
      publicUrl: publicUrl ? { set: true, https: publicUrl.startsWith('https://') } : { set: false, https: false },
      redirectUri: this.redirectUri(),
      graphVersion: this.graph.version,
    };
  }

  redirectUri() {
    const web = (this.config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000').split(',')[0].trim().replace(/\/+$/, '');
    return `${web}/social/accounts/facebook`;
  }

  list(ctx: TenantContext, includeDisconnected = false) {
    return this.db.tenant(ctx, (tx) =>
      tx.socialAccount.findMany({
        where: { organizationId: ctx.organizationId, ...(includeDisconnected ? {} : { status: { not: 'DISCONNECTED' } }) },
        include: ACCOUNT_INCLUDE,
        orderBy: [{ platform: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      }),
    );
  }

  /** Starts Facebook Login: a one-time state bound to this member and organization. */
  async start(ctx: TenantContext) {
    if (!this.graph.socialConfigured) throw socialNotConnected();
    if (!this.graph.loginConfigured)
      throw businessRule('LOGIN_NOT_CONFIGURED', 'Facebook Login needs META_APP_ID and META_APP_SECRET on the server');
    if (!this.secrets.configured)
      throw businessRule('SECRETS_NOT_CONFIGURED', 'The server has no SECRETS_KEY, so it cannot store Page tokens');
    const state = randomBytes(24).toString('base64url');
    await this.redis.set(stateKey(state), JSON.stringify({ o: ctx.organizationId, m: ctx.membershipId }), 'EX', STATE_TTL_S);
    return { url: this.graph.loginDialogUrl(this.redirectUri(), state), redirectUri: this.redirectUri(), expiresInSeconds: STATE_TTL_S };
  }

  /**
   * Finishes Facebook Login: checks the state (once only, same member), exchanges the code on the
   * server and lists the Pages and Instagram accounts granted. Nothing is connected until the admin chooses.
   */
  async callback(ctx: TenantContext, dto: D.FacebookCallbackDto) {
    if (!this.graph.socialConfigured) throw socialNotConnected();
    const raw = await this.redis.getdel(stateKey(dto.state));
    const st = raw ? (JSON.parse(raw) as { o: string; m: string }) : null;
    if (!st || st.o !== ctx.organizationId || st.m !== ctx.membershipId) {
      throw businessRule('LOGIN_STATE_INVALID', 'This Facebook sign-in has expired or was started by someone else. Start again.');
    }
    let userToken: string;
    let pages: GrantedPage[];
    let user: { id: string } | null = null;
    let scopes: string[] = [];
    try {
      userToken = await this.graph.exchangeLoginCode(dto.code, this.redirectUri());
      user = await this.graph.me(userToken);
      scopes = (await this.graph.debugToken(userToken)).scopes;
      pages = await this.graph.grantedPages(userToken);
    } catch (e) {
      throw metaFailure(e);
    }
    const existing = await this.db.tenant(ctx, (tx) =>
      tx.socialAccount.findMany({
        where: { organizationId: ctx.organizationId, status: { not: 'DISCONNECTED' } },
        select: { platform: true, externalId: true },
      }),
    );
    const connected = (platform: SocialPlatform, id: string) => existing.some((x) => x.platform === platform && x.externalId === id);
    const selectionId = randomUUID();
    const sel: Selection = { organizationId: ctx.organizationId, membershipId: ctx.membershipId, facebookUserId: user.id, scopes, pages };
    await this.redis.set(
      selectionKey(selectionId),
      this.secrets.seal(JSON.stringify(sel), `social-selection:${ctx.organizationId}:${selectionId}`),
      'EX',
      SELECTION_TTL_S,
    );
    await this.db.tenant(ctx, (tx) =>
      this.audit.record(tx, ctx, {
        action: 'social_account.login_completed',
        entityType: 'organization',
        entityId: ctx.organizationId,
        after: { pages: pages.length, instagram: pages.filter((p) => p.instagram).length, scopes },
      }),
    );
    return {
      selectionId,
      expiresInSeconds: SELECTION_TTL_S,
      grantedPermissions: scopes,
      missingPermissions: Object.values(PUBLISH_SCOPE).filter((s) => !scopes.includes(s)),
      pages: pages.map((p) => ({
        id: p.id,
        name: p.name,
        alreadyConnected: connected('FACEBOOK_PAGE', p.id),
        instagram: p.instagram
          ? {
              id: p.instagram.id,
              username: p.instagram.username,
              name: p.instagram.name,
              alreadyConnected: connected('INSTAGRAM', p.instagram.id),
            }
          : null,
      })),
    };
  }

  /** Connects the chosen accounts (from Facebook Login), or the Page of a pasted token. */
  async connect(ctx: TenantContext, dto: D.ConnectAccountsDto): Promise<AccountRow[]> {
    if (!this.graph.socialConfigured) throw socialNotConnected();
    if (!this.secrets.configured)
      throw businessRule('SECRETS_NOT_CONFIGURED', 'The server has no SECRETS_KEY, so it cannot store Page tokens');
    type Pick = {
      platform: SocialPlatform;
      externalId: string;
      name: string;
      username: string | null;
      pageId: string | null;
      token: string;
    };
    const picks: Pick[] = [];
    let method: 'FACEBOOK_LOGIN' | 'PASTED_TOKEN';
    let userId: string | null = null;
    let scopes: string[] = [];

    if (dto.selectionId) {
      method = 'FACEBOOK_LOGIN';
      const sealed = await this.redis.get(selectionKey(dto.selectionId));
      let sel: Selection | null = null;
      try {
        sel = sealed
          ? (JSON.parse(this.secrets.open(sealed, `social-selection:${ctx.organizationId}:${dto.selectionId}`)) as Selection)
          : null;
      } catch {
        sel = null;
      }
      if (!sel || sel.organizationId !== ctx.organizationId || sel.membershipId !== ctx.membershipId) {
        throw businessRule(
          'SELECTION_EXPIRED',
          'This choice of Pages has expired or belongs to someone else. Sign in with Facebook again.',
        );
      }
      userId = sel.facebookUserId;
      scopes = sel.scopes;
      for (const a of dto.accounts ?? []) {
        const page = sel.pages.find((p) => (a.platform === 'FACEBOOK_PAGE' ? p.id === a.externalId : p.instagram?.id === a.externalId));
        if (!page) throw businessRule('ACCOUNT_NOT_GRANTED', `Account ${a.externalId} was not among those Facebook granted`);
        picks.push(
          a.platform === 'FACEBOOK_PAGE'
            ? { platform: a.platform, externalId: page.id, name: page.name, username: null, pageId: null, token: page.accessToken }
            : {
                platform: a.platform,
                externalId: page.instagram!.id,
                name: page.instagram!.name ?? page.instagram!.username ?? page.instagram!.id,
                username: page.instagram!.username,
                pageId: page.id,
                token: page.accessToken,
              },
        );
      }
    } else {
      method = 'PASTED_TOKEN';
      if (this.graph.simulated)
        throw businessRule(
          'SIMULATOR_NO_PASTED_TOKEN',
          'The simulator connects test accounts through its own sign-in; a pasted token is not used',
        );
      const token = dto.pageToken!;
      let page;
      try {
        page = await this.graph.pageOfToken(token);
        if (this.graph.loginConfigured) {
          const info = await this.graph.debugToken(token);
          if (!info.valid) throw new MetaGraphError('Meta says this token is not valid', true, 190);
          scopes = info.scopes;
        }
      } catch (e) {
        throw metaFailure(e);
      }
      picks.push({ platform: 'FACEBOOK_PAGE', externalId: page.id, name: page.name, username: null, pageId: null, token });
      if (dto.includeInstagram) {
        if (!page.instagram) throw businessRule('NO_INSTAGRAM', 'This Page has no linked Instagram professional account');
        picks.push({
          platform: 'INSTAGRAM',
          externalId: page.instagram.id,
          name: page.instagram.name ?? page.instagram.username ?? page.instagram.id,
          username: page.instagram.username,
          pageId: page.id,
          token,
        });
      }
    }

    const ids = await this.db.tenant(ctx, async (tx) => {
      const out: string[] = [];
      for (const p of picks) {
        const before = await tx.socialAccount.findUnique({
          where: {
            organizationId_platform_externalId: { organizationId: ctx.organizationId, platform: p.platform, externalId: p.externalId },
          },
        });
        if (before && before.simulated !== this.graph.simulated)
          throw businessRule(
            'SIMULATED_ACCOUNT_MISMATCH',
            before.simulated
              ? `${before.name} is a simulated test account`
              : `${before.name} is a real account and the server runs the simulator`,
          );
        const id = before?.id ?? uuidv7();
        const data = {
          name: p.name,
          username: p.username,
          pageExternalId: p.pageId,
          tokenCiphertext: this.secrets.seal(p.token, accountSecretContext(ctx.organizationId, id)),
          tokenExpiresAt: null,
          grantedPermissions: scopes,
          status: 'CONNECTED' as const,
          statusReason:
            scopes.length && !scopes.includes(PUBLISH_SCOPE[p.platform]) ? `Missing the ${PUBLISH_SCOPE[p.platform]} permission` : null,
          connectMethod: method,
          facebookUserId: userId,
          lastCheckedAt: new Date(),
          connectedById: ctx.membershipId,
          connectedAt: new Date(),
          disconnectedAt: null,
        };
        if (before) {
          await tx.socialAccount.update({ where: { id: before.id }, data: { ...data, version: { increment: 1 } } });
        } else {
          await tx.socialAccount.create({
            data: {
              id,
              organizationId: ctx.organizationId,
              platform: p.platform,
              externalId: p.externalId,
              simulated: this.graph.simulated,
              ...data,
            },
          });
        }
        await this.audit.record(tx, ctx, {
          action: before ? 'social_account.reconnected' : 'social_account.connected',
          entityType: 'social_account',
          entityId: id,
          before: before ? { status: before.status, name: before.name } : undefined,
          // Never the token.
          after: {
            platform: p.platform,
            externalId: p.externalId,
            name: p.name,
            method,
            grantedPermissions: scopes,
            simulated: this.graph.simulated,
          },
        });
        out.push(id);
      }
      return out;
    });
    if (dto.selectionId) await this.redis.del(selectionKey(dto.selectionId));
    return this.db.tenant(ctx, (tx) =>
      tx.socialAccount.findMany({ where: { organizationId: ctx.organizationId, id: { in: ids } }, include: ACCOUNT_INCLUDE }),
    );
  }

  /**
   * Disconnects in a safe order: hold the posts waiting for it, stop the Page's webhooks, take back the
   * app's permissions (only when nothing else here still uses that Facebook user's grant), then delete
   * the token. Steps on Meta's side are tried once; a failure there is recorded but never keeps the token.
   */
  async disconnect(ctx: TenantContext, id: string) {
    const account = await this.db.tenant(ctx, async (tx) => {
      const a = await this.visible(tx, ctx, id);
      if (a.status === 'DISCONNECTED') throw businessRule('ALREADY_DISCONNECTED', 'This account is already disconnected');
      await holdQueuedTargets(tx, ctx.organizationId, a.id, 'The account was disconnected');
      return a;
    });
    const steps: { step: string; ok: boolean; error?: string }[] = [{ step: 'hold_posts', ok: true }];
    const token = this.tokenOf(account);
    if (token && this.graph.socialConfigured && account.simulated !== this.graph.simulated) {
      // Never send a simulated token to Meta, or a real one to the simulator; the token is still deleted.
      steps.push({
        step: 'revoke',
        ok: true,
        error: account.simulated ? 'Not needed: a simulated test account' : 'Skipped: the server runs the simulator',
      });
    } else if (token && this.graph.socialConfigured) {
      if (account.platform === 'FACEBOOK_PAGE') {
        // A lead-ads source may rely on the Page's webhook subscription; leave it then.
        const leadSource = await this.db.tenant(ctx, (tx) =>
          tx.intakeSource.count({ where: { organizationId: ctx.organizationId, metaPageId: account.externalId, active: true } }),
        );
        if (leadSource) steps.push({ step: 'remove_subscription', ok: true, error: 'Kept: a lead source uses this Page' });
        else steps.push(await attempt('remove_subscription', () => this.graph.unsubscribePage(account.externalId, token)));
      }
      const others = account.facebookUserId
        ? await this.db.tenant(ctx, (tx) =>
            tx.socialAccount.count({
              where: {
                organizationId: ctx.organizationId,
                facebookUserId: account.facebookUserId,
                status: { not: 'DISCONNECTED' },
                id: { not: account.id },
              },
            }),
          )
        : 0;
      if (account.facebookUserId && !others) steps.push(await attempt('revoke', () => this.graph.revoke(account.facebookUserId!, token)));
      else
        steps.push({
          step: 'revoke',
          ok: true,
          error: account.facebookUserId ? 'Kept: other connected accounts use the same grant' : 'Not needed: a pasted token',
        });
    }
    return this.db.tenant(ctx, async (tx) => {
      const after = await tx.socialAccount.update({
        where: { id: account.id },
        data: { status: 'DISCONNECTED', statusReason: null, tokenCiphertext: null, disconnectedAt: new Date(), version: { increment: 1 } },
        include: ACCOUNT_INCLUDE,
      });
      steps.push({ step: 'delete_token', ok: true });
      await this.audit.record(tx, ctx, {
        action: 'social_account.disconnected',
        entityType: 'social_account',
        entityId: account.id,
        before: { status: account.status },
        after: { status: 'DISCONNECTED', steps },
      });
      return { account: after, steps };
    });
  }

  /** Checks the token with Meta now (the daily job does the same for every account). */
  async check(ctx: TenantContext, id: string) {
    const account = await this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
    if (account.status === 'DISCONNECTED') throw businessRule('ACCOUNT_DISCONNECTED', 'Connect the account again first');
    if (!this.graph.socialConfigured) throw socialNotConnected();
    await this.checkOne(account, new Date(), ctx);
    return this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
  }

  /** Which projects an account serves and who may post to it. */
  setAccess(ctx: TenantContext, id: string, dto: D.AccountAccessDto) {
    return this.db.tenant(ctx, async (tx) => {
      const a = await this.visible(tx, ctx, id);
      const projects = await tx.project.count({ where: { organizationId: ctx.organizationId, id: { in: dto.projectIds } } });
      if (projects !== dto.projectIds.length) throw businessRule('INVALID_PROJECT', 'A project was not found');
      const members = await tx.membership.count({
        where: { organizationId: ctx.organizationId, id: { in: dto.posterIds }, status: 'ACTIVE' },
      });
      if (members !== dto.posterIds.length) throw businessRule('INVALID_MEMBER', 'A member was not found or is not active');
      const before = { projectIds: a.projects.map((p) => p.project.id), posterIds: a.posters.map((p) => p.member.id) };
      await tx.socialAccountProject.deleteMany({ where: { organizationId: ctx.organizationId, accountId: id } });
      await tx.socialAccountPoster.deleteMany({ where: { organizationId: ctx.organizationId, accountId: id } });
      if (dto.projectIds.length)
        await tx.socialAccountProject.createMany({
          data: dto.projectIds.map((projectId) => ({ organizationId: ctx.organizationId, accountId: id, projectId })),
        });
      if (dto.posterIds.length)
        await tx.socialAccountPoster.createMany({
          data: dto.posterIds.map((memberId) => ({ organizationId: ctx.organizationId, accountId: id, memberId })),
        });
      await tx.socialAccount.update({ where: { id }, data: { version: { increment: 1 } } });
      await this.audit.record(tx, ctx, {
        action: 'social_account.access_changed',
        entityType: 'social_account',
        entityId: id,
        before,
        after: dto,
      });
      return this.visible(tx, ctx, id);
    });
  }

  /** The daily token check of every connected account, in every organization. */
  async checkAll(now = new Date()) {
    const totals = { checked: 0, problems: 0 };
    const orgs = await this.db.global(
      (tx) => tx.$queryRaw<{ organization_id: string }[]>`SELECT * FROM organizations_with_social_accounts()`,
    );
    for (const { organization_id: organizationId } of orgs) {
      const accounts = await this.db.tenant({ organizationId, userId: '' }, (tx) =>
        tx.socialAccount.findMany({ where: { organizationId, status: 'CONNECTED' } }),
      );
      for (const a of accounts) {
        totals.checked++;
        if (!(await this.checkOne(a, now, null))) totals.problems++;
      }
    }
    return totals;
  }

  /**
   * Asks Meta whether the token still works and may publish. A token that does not: the account needs
   * reconnecting, its queued posts are held, and whoever connected it and the account admins are told.
   * A Meta outage changes nothing. Returns false when the account has a problem.
   */
  async checkOne(account: SocialAccount, now: Date, ctx: TenantContext | null): Promise<boolean> {
    const token = this.tokenOf(account);
    let problem: string | null = null;
    let info: { expiresAt: Date | null; scopes: string[] } | null = null;
    // Not checked: the simulator cannot vouch for a real token, and Meta would refuse a simulated one.
    // The publisher holds its posts with the reason instead.
    if (account.simulated !== this.graph.simulated) return true;
    if (!token) problem = 'No token is saved for this account';
    else {
      try {
        if (this.graph.loginConfigured) {
          const t = await this.graph.debugToken(token);
          info = t;
          if (!t.valid) problem = 'Meta says the token is no longer valid';
          else if (t.scopes.length && !t.scopes.includes(PUBLISH_SCOPE[account.platform]))
            problem = `Missing the ${PUBLISH_SCOPE[account.platform]} permission`;
          else if (t.expiresAt && t.expiresAt.getTime() < now.getTime()) problem = 'The token has expired';
        } else {
          await this.graph.pageOfToken(token);
        }
      } catch (e) {
        if (e instanceof MetaGraphError && (e.tokenProblem || e.permanent)) problem = e.message;
        else {
          this.logger.warn(`Token check for social account ${account.id} could not reach Meta`);
          return true; // Try again tomorrow; an outage is not the account's fault.
        }
      }
    }
    const orgCtx = { organizationId: account.organizationId, userId: ctx?.userId ?? '' };
    await this.db.tenant(orgCtx, async (tx) => {
      await tx.socialAccount.update({
        where: { id: account.id },
        data: {
          lastCheckedAt: now,
          ...(info ? { tokenExpiresAt: info.expiresAt, ...(info.scopes.length ? { grantedPermissions: info.scopes } : {}) } : {}),
          ...(problem ? { status: 'NEEDS_RECONNECT', statusReason: problem.slice(0, 500) } : { status: 'CONNECTED', statusReason: null }),
        },
      });
      if (problem && account.status !== 'NEEDS_RECONNECT') await this.markNeedsReconnect(tx, account, problem, ctx);
    });
    return !problem;
  }

  /** The token stopped working: hold its queued posts and tell the people who can fix it. */
  async markNeedsReconnect(
    tx: Tx,
    account: Pick<SocialAccount, 'id' | 'organizationId' | 'name' | 'connectedById'>,
    reason: string,
    ctx: TenantContext | null,
  ) {
    await tx.socialAccount.update({ where: { id: account.id }, data: { status: 'NEEDS_RECONNECT', statusReason: reason.slice(0, 500) } });
    await holdQueuedTargets(tx, account.organizationId, account.id, `The account needs reconnecting: ${reason}`);
    const admins = await membersWith(tx, account.organizationId, 'social:connect');
    await notifyMany(tx, account.organizationId, [account.connectedById, ...admins], {
      kind: 'social.account_needs_reconnect',
      title: `${account.name} needs reconnecting`,
      body: `Posts to it are on hold. ${reason}`.slice(0, 2000),
      link: '/social/accounts',
      entityType: 'social_account',
      entityId: account.id,
      dedupeKey: `social-account:${account.id}:reconnect:${new Date().toISOString().slice(0, 10)}`,
    });
    await this.audit.record(
      tx,
      ctx ?? { organizationId: account.organizationId },
      { action: 'social_account.needs_reconnect', entityType: 'social_account', entityId: account.id, after: { reason } },
      ctx ? 'USER' : 'SYSTEM',
    );
  }

  /** The account's Page token, or null if none is saved. */
  tokenOf(a: Pick<SocialAccount, 'tokenCiphertext' | 'organizationId' | 'id'>): string | null {
    if (!a.tokenCiphertext) return null;
    try {
      return this.secrets.open(a.tokenCiphertext, accountSecretContext(a.organizationId, a.id));
    } catch {
      return null;
    }
  }

  /**
   * What the simulator "published" to a simulated account (ADR 0036): the exact text and images Meta would
   * have received, newest first, each with the post it came from when it is still in this organization.
   */
  async simulatedFeed(ctx: TenantContext, id: string) {
    const account = await this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
    if (!account.simulated) throw businessRule('NOT_SIMULATED', 'This is a real account; its posts are on Facebook or Instagram');
    if (!(this.graph instanceof SimulatedSocialGraph))
      throw businessRule('SIMULATOR_OFF', 'The simulator is not running (SOCIAL_PROVIDER is not simulator), so its posts cannot be shown');
    const feed = await this.graph.feed(account.externalId);
    const targets = feed.length
      ? await this.db.tenant(ctx, (tx) =>
          tx.socialPostTarget.findMany({
            where: { organizationId: ctx.organizationId, accountId: account.id, metaPostId: { in: feed.map((f) => f.id) } },
            select: { metaPostId: true, postId: true },
          }),
        )
      : [];
    // The simulator keeps one feed per Page id; only posts this organization made through this account are shown.
    return feed.flatMap((f) => {
      const t = targets.find((x) => x.metaPostId === f.id);
      return t ? [{ ...f, postId: t.postId }] : [];
    });
  }

  async visible(tx: Tx, ctx: TenantContext, id: string): Promise<AccountRow> {
    const a = await tx.socialAccount.findFirst({ where: { id, organizationId: ctx.organizationId }, include: ACCOUNT_INCLUDE });
    if (!a) throw notFound('Social account');
    return a;
  }

  /** Only for members who may connect accounts (the controller checks the permission). */
  assertMayConnect(ctx: TenantContext) {
    if (!ctx.permissions.has('social:connect')) throw forbidden();
  }
}

async function attempt(step: string, fn: () => Promise<void>) {
  try {
    await fn();
    return { step, ok: true };
  } catch (e) {
    return { step, ok: false, error: e instanceof MetaGraphError ? e.message : 'Could not reach Meta' };
  }
}

function metaFailure(e: unknown) {
  if (e instanceof HttpException) return e;
  const msg = e instanceof MetaGraphError ? e.message : 'Could not reach Meta';
  if (e instanceof MetaGraphError && e.permanent) return businessRule('META_REFUSED', msg);
  return new HttpException({ code: 'META_UNAVAILABLE', message: msg }, HttpStatus.BAD_GATEWAY);
}
