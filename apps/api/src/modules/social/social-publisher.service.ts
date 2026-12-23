import { Injectable, Logger } from '@nestjs/common';
import type { SocialAccount, SocialPostTarget, SocialTargetStatus } from '@reos/db';
import { randomUUID } from 'node:crypto';
import { MetaGraphError } from '../../infrastructure/meta/meta-graph';
import { SocialGraph } from '../../infrastructure/meta/social-graph';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { emitEvent } from '../workflows/events';
import { MediaService } from './media.service';
import { notifyMany, refreshPostStatus } from './social-common';
import { SocialAccountsService } from './social-accounts.service';
import { socialSettings } from './social-posts.service';
import { captionFor, retryWaitMinutes } from './social-rules';

/** How long a claimed target is reserved for the process publishing it; renewed at every saved step. */
export const LEASE_MS = 3 * 60_000;
const BATCH = 10;
/** Instagram processes an image in seconds; it is checked this many times before trying again later. */
const CONTAINER_POLLS = 5;
/** When Instagram's own daily limit is reached, wait this long before looking again. */
const LIMIT_WAIT_MIN = 30;

type Outcome = 'published' | 'retry' | 'failed' | 'held' | 'check' | 'cancelled' | 'lost';

/** The step can't go on: the lease passed to another process, or the target is gone. */
class LeaseLost extends Error {}

interface Claimed extends SocialPostTarget {
  /** PUBLISHING when a previous publisher stopped half-way (its lease lapsed). */
  previousStatus: SocialTargetStatus;
}

/**
 * Publishes due posts to each account separately (ADR 0035). Runs every minute in every organization and
 * is safe in several processes at once: targets are claimed with FOR UPDATE SKIP LOCKED and a lease that
 * every saved step renews. Meta's ids are saved at each step, and before any retry the publisher asks
 * Meta whether the post already exists, so a crash between Meta's answer and our save never makes a
 * second post.
 */
@Injectable()
export class SocialPublisherService {
  private readonly logger = new Logger('SocialPublisher');
  /** Pause between Instagram processing checks. Tests set it to 0. */
  pollDelayMs = 3_000;

  constructor(
    private readonly db: PrismaService,
    private readonly graph: SocialGraph,
    private readonly media: MediaService,
    private readonly accounts: SocialAccountsService,
    private readonly audit: AuditService,
  ) {}

  async drain(now = new Date()) {
    const totals: Record<Outcome, number> = { published: 0, retry: 0, failed: 0, held: 0, check: 0, cancelled: 0, lost: 0 };
    if (!this.graph.socialConfigured) return totals;
    const orgs = await this.db.global(
      (tx) => tx.$queryRaw<{ organization_id: string }[]>`SELECT * FROM organizations_with_social_due(${now})`,
    );
    for (const { organization_id: organizationId } of orgs) {
      for (const t of await this.claim(organizationId, now)) {
        let outcome: Outcome;
        try {
          outcome = await this.processOne(t, now);
        } catch (e) {
          if (!(e instanceof LeaseLost)) throw e;
          outcome = 'lost';
        }
        totals[outcome]++;
      }
    }
    return totals;
  }

  private claim(organizationId: string, now: Date): Promise<Claimed[]> {
    return this.db.tenant({ organizationId, userId: '' }, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; status: SocialTargetStatus }[]>`
        SELECT id, status FROM social_post_targets
        WHERE organization_id = ${organizationId}::uuid
          AND ((status = 'QUEUED' AND next_attempt_at <= ${now}) OR (status = 'PUBLISHING' AND lease_until <= ${now}))
        ORDER BY next_attempt_at NULLS FIRST, id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`;
      const out: Claimed[] = [];
      for (const r of rows) {
        const t = await tx.socialPostTarget.update({
          where: { id: r.id },
          data: {
            status: 'PUBLISHING',
            leaseToken: randomUUID(),
            leaseUntil: new Date(now.getTime() + LEASE_MS),
            // A lapsed lease is the same attempt picked up again, not a new one.
            ...(r.status === 'QUEUED' ? { attempts: { increment: 1 } } : {}),
          },
        });
        if (!t.attemptStartedAt) await tx.socialPostTarget.update({ where: { id: t.id }, data: { attemptStartedAt: now } });
        out.push({ ...t, attemptStartedAt: t.attemptStartedAt ?? now, previousStatus: r.status });
      }
      // A post whose first account has started is publishing.
      for (const postId of new Set(out.map((t) => t.postId))) await refreshPostStatus(tx, organizationId, postId);
      return out;
    });
  }

  private async processOne(t: Claimed, now: Date): Promise<Outcome> {
    const ctx = { organizationId: t.organizationId, userId: '' };
    const { post, account, settings, imageIds } = await this.db.tenant(ctx, async (tx) => ({
      post: await tx.socialPost.findFirstOrThrow({ where: { id: t.postId, organizationId: t.organizationId } }),
      account: await tx.socialAccount.findFirstOrThrow({ where: { id: t.accountId, organizationId: t.organizationId } }),
      settings: await socialSettings(tx, t.organizationId),
      imageIds: (
        await tx.socialPostMedia.findMany({ where: { postId: t.postId, organizationId: t.organizationId }, orderBy: { position: 'asc' } })
      ).map((m) => m.mediaId),
    }));

    if (!['SCHEDULED', 'PUBLISHING', 'PARTLY_PUBLISHED', 'FAILED'].includes(post.status)) {
      return this.finish(t, 'CANCELLED', { lastError: 'The post is no longer approved' });
    }
    if (account.status !== 'CONNECTED') return this.finish(t, 'HELD', { lastError: 'The account is not connected' });
    // A simulated account is never published to Meta, and the simulator never "publishes" for a real one (ADR 0036).
    if (account.simulated !== this.graph.simulated) {
      return this.finish(t, 'HELD', {
        lastError: account.simulated
          ? 'This is a simulated test account; the server now publishes to Meta, so it is not used'
          : 'The server runs the simulator (SOCIAL_PROVIDER=simulator), so nothing is published to this real account',
      });
    }
    const token = this.accounts.tokenOf(account);
    if (!token) return this.finish(t, 'HELD', { lastError: 'No token is saved for this account; reconnect it' });

    // Too late to go out on its own: a person decides (the first try only; retries keep going).
    const lateMs = now.getTime() - post.scheduledAt.getTime();
    if (
      t.previousStatus === 'QUEUED' &&
      t.attempts === 1 &&
      !t.metaContainerId &&
      !t.metaChildIds.length &&
      lateMs > settings.latePublishMinutes * 60_000
    ) {
      return this.finish(t, 'HELD', {
        lastError: `Not published: it was due ${Math.round(lateMs / 60_000)} minutes ago, past the late window`,
      });
    }

    const caption = captionFor(account.platform, post);
    const urls = imageIds.map((id) => this.media.signedUrl(t.organizationId, id, now));
    if (urls.some((u) => !u)) {
      return this.finish(t, 'FAILED', { lastError: 'The server has no PUBLIC_API_URL (or SECRETS_KEY), so Meta cannot fetch the images' });
    }

    try {
      // Check with Meta before anything is sent again: it may have made the post before we saved its id.
      if (t.attempts > 1 || t.previousStatus === 'PUBLISHING') {
        const found = await this.reconcile(t, account, token, caption);
        if (found === 'check')
          return this.finish(t, 'CHECK_NEEDED', {
            lastError: 'Meta reports this as published but the post was not found; check the account',
          });
        if (found) return this.published(t, account, token, found);
      }
      const postId =
        account.platform === 'FACEBOOK_PAGE'
          ? await this.publishFacebook(t, account, token, urls as string[], caption)
          : await this.publishInstagram(t, account, token, urls as string[], caption, now);
      if (postId === 'retry') return 'retry';
      return this.published(t, account, token, postId);
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      const err = e instanceof MetaGraphError ? e : new MetaGraphError('Could not reach Meta', false);
      if (err.tokenProblem) {
        await this.db.tenant(ctx, (tx) => this.accounts.markNeedsReconnect(tx, account, err.message, null));
        return this.finish(t, 'FAILED', { lastError: err.message, notify: true });
      }
      if (err.permanent || t.attempts >= settings.publishMaxAttempts)
        return this.finish(t, 'FAILED', { lastError: err.message, notify: true });
      return this.finish(t, 'QUEUED', {
        lastError: err.message,
        nextAttemptAt: new Date(now.getTime() + retryWaitMinutes(t.attempts) * 60_000),
      });
    }
  }

  private async publishFacebook(t: Claimed, account: SocialAccount, token: string, urls: string[], caption: string): Promise<string> {
    if (urls.length === 1) return this.graph.pagePhoto(account.externalId, token, urls[0], caption);
    const photos = [...t.metaChildIds];
    for (let i = photos.length; i < urls.length; i++) {
      photos.push(await this.graph.pagePhotoUnpublished(account.externalId, token, urls[i]));
      await this.save(t, { metaChildIds: photos });
    }
    return this.graph.pageMultiPhotoPost(account.externalId, token, photos, caption);
  }

  private async publishInstagram(t: Claimed, account: SocialAccount, token: string, urls: string[], caption: string, now: Date) {
    const limit = await this.graph.igPublishingLimit(account.externalId, token);
    if (limit.used >= limit.total) {
      await this.finish(t, 'QUEUED', {
        lastError: `Instagram's limit of ${limit.total} posts in 24 hours is reached; trying again later`,
        nextAttemptAt: new Date(now.getTime() + LIMIT_WAIT_MIN * 60_000),
        keepAttempt: true,
      });
      return 'retry' as const;
    }
    let container = t.metaContainerId;
    if (!container) {
      if (urls.length === 1) {
        container = await this.graph.igImageContainer(account.externalId, token, urls[0], { caption });
      } else {
        const children = [...t.metaChildIds];
        for (let i = children.length; i < urls.length; i++) {
          children.push(await this.graph.igImageContainer(account.externalId, token, urls[i], { carouselItem: true }));
          await this.save(t, { metaChildIds: children });
        }
        container = await this.graph.igCarouselContainer(account.externalId, token, children, caption);
      }
      await this.save(t, { metaContainerId: container });
    }
    for (let i = 0; i < CONTAINER_POLLS; i++) {
      const status = await this.graph.igContainerStatus(container, token);
      if (status === 'FINISHED') return this.graph.igPublish(account.externalId, token, container);
      if (status === 'ERROR' || status === 'EXPIRED') {
        // Start again with fresh containers next time.
        await this.save(t, { metaContainerId: null, metaChildIds: [] });
        throw new MetaGraphError(`Instagram could not process the image (${status.toLowerCase()})`, false);
      }
      if (status === 'PUBLISHED') throw new MetaGraphError('The container was already published', false);
      if (this.pollDelayMs) await new Promise((r) => setTimeout(r, this.pollDelayMs));
      await this.save(t, {});
    }
    throw new MetaGraphError('Instagram is still processing the image', false);
  }

  /**
   * Whether Meta already has this post from an earlier try: the post id if so, 'check' when Meta says it
   * was published but we cannot find it, or null when it is safe to publish.
   */
  private async reconcile(t: Claimed, account: SocialAccount, token: string, caption: string): Promise<string | null> {
    // Only posts made after this account was added to the post can be ours (an older post may share the caption).
    const since = t.createdAt;
    if (account.platform === 'FACEBOOK_PAGE') {
      const posts = await this.graph.recentPagePosts(account.externalId, token, since);
      return posts.find((p) => p.message?.trim() === caption.trim())?.id ?? null;
    }
    if (!t.metaContainerId) return null;
    const status = await this.graph.igContainerStatus(t.metaContainerId, token);
    if (status !== 'PUBLISHED') return null;
    const media = await this.graph.igRecentMedia(account.externalId, token);
    const hit = media.find(
      (m) => m.caption?.trim() === caption.trim() && (!m.timestamp || new Date(m.timestamp).getTime() >= since.getTime() - 60_000),
    );
    return hit?.id ?? 'check';
  }

  private async published(t: Claimed, account: SocialAccount, token: string, postId: string): Promise<Outcome> {
    // Saved before anything else, so a crash after this point cannot lead to a second post.
    await this.save(t, { metaPostId: postId });
    const permalink = await this.graph.permalink(postId, token, account.platform);
    return this.finish(t, 'PUBLISHED', { permalink, postId, notify: true });
  }

  /** Saves a step, only while this process still holds the lease, and renews it. */
  private async save(t: Claimed, data: { metaChildIds?: string[]; metaContainerId?: string | null; metaPostId?: string }) {
    const { count } = await this.db.tenant({ organizationId: t.organizationId, userId: '' }, (tx) =>
      tx.socialPostTarget.updateMany({
        where: { id: t.id, organizationId: t.organizationId, status: 'PUBLISHING', leaseToken: t.leaseToken },
        data: { ...data, leaseUntil: new Date(Date.now() + LEASE_MS) },
      }),
    );
    if (!count) throw new LeaseLost();
    Object.assign(t, data);
  }

  private async finish(
    t: Claimed,
    status: SocialTargetStatus,
    o: {
      lastError?: string;
      nextAttemptAt?: Date;
      permalink?: string | null;
      postId?: string;
      notify?: boolean;
      keepAttempt?: boolean;
    } = {},
  ): Promise<Outcome> {
    const ctx = { organizationId: t.organizationId, userId: '' };
    return this.db.tenant(ctx, async (tx) => {
      const { count } = await tx.socialPostTarget.updateMany({
        where: { id: t.id, organizationId: t.organizationId, status: 'PUBLISHING', leaseToken: t.leaseToken },
        data: {
          status,
          leaseToken: null,
          leaseUntil: null,
          lastError: status === 'PUBLISHED' ? null : (o.lastError?.slice(0, 500) ?? null),
          nextAttemptAt: status === 'QUEUED' ? (o.nextAttemptAt ?? new Date()) : null,
          ...(status === 'PUBLISHED' ? { publishedAt: new Date(), permalink: o.permalink ?? null, attemptStartedAt: null } : {}),
          ...(o.keepAttempt ? { attempts: { decrement: 1 } } : {}),
        },
      });
      if (!count) throw new LeaseLost();
      const postStatus = await refreshPostStatus(tx, t.organizationId, t.postId);
      await this.audit.record(
        tx,
        { organizationId: t.organizationId },
        {
          action: `social_post.target_${status.toLowerCase()}`,
          entityType: 'social_post',
          entityId: t.postId,
          after: {
            targetId: t.id,
            accountId: t.accountId,
            attempts: t.attempts,
            metaPostId: o.postId ?? null,
            error: o.lastError ?? null,
            ...(this.graph.simulated ? { simulated: true } : {}),
          },
        },
        'SYSTEM',
      );
      if (postStatus === 'PUBLISHED') {
        await emitEvent(tx, {
          organizationId: t.organizationId,
          type: 'social_post.published',
          leadId: null,
          entityType: 'social_post',
          entityId: t.postId,
          data: { postId: t.postId, simulated: this.graph.simulated },
          actorId: null,
        });
      }
      if (postStatus && ['PUBLISHED', 'PARTLY_PUBLISHED', 'FAILED'].includes(postStatus))
        await this.tellAuthor(tx, t.organizationId, t.postId, postStatus);
      else if (o.notify && status === 'FAILED') await this.tellAuthor(tx, t.organizationId, t.postId, 'FAILED', t.id);
      return (
        {
          PUBLISHED: 'published',
          QUEUED: 'retry',
          FAILED: 'failed',
          HELD: 'held',
          CHECK_NEEDED: 'check',
          CANCELLED: 'cancelled',
        } as Record<string, Outcome>
      )[status];
    });
  }

  private async tellAuthor(tx: Tx, organizationId: string, postId: string, status: string, targetId?: string) {
    const post = await tx.socialPost.findFirstOrThrow({
      where: { id: postId, organizationId },
      select: { authorId: true, submittedById: true, caption: true, targets: { select: { account: { select: { simulated: true } } } } },
    });
    const base =
      status === 'PUBLISHED'
        ? 'Post published'
        : status === 'PARTLY_PUBLISHED'
          ? 'Post partly published'
          : targetId
            ? 'A post failed on one account'
            : 'Post failed';
    // Never let a simulated result read like a live one (ADR 0036).
    const title = post.targets.some((t) => t.account.simulated) ? `${base} (simulated, not on Facebook or Instagram)` : base;
    await notifyMany(tx, organizationId, [post.authorId, post.submittedById], {
      kind: status === 'PUBLISHED' ? 'social.post_published' : 'social.post_failed',
      title,
      body: post.caption.slice(0, 160),
      link: `/social/posts/${postId}`,
      entityType: 'social_post',
      entityId: postId,
      dedupeKey: `social-post:${postId}:${status.toLowerCase()}${targetId ? `:${targetId}` : ''}`,
    });
  }
}
