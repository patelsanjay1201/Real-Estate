import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type SocialApprovalMode, type SocialPostStatus } from '@reos/db';
import { businessRule, conflict, forbidden, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import * as D from './social.dto';
import { membersWith, notifyMany, refreshPostStatus } from './social-common';
import { checkPost, EDITABLE, mentionsPriceOrOffer, needsApproval, normalizeHashtags, type CheckResult } from './social-rules';

export const POST_INCLUDE = {
  project: { select: { id: true, name: true, reraNumber: true } },
  campaign: { select: { id: true, code: true, name: true } },
  festival: { select: { id: true, name: true, date: true } },
  author: { select: { id: true, user: { select: { fullName: true } } } },
  submittedBy: { select: { id: true, user: { select: { fullName: true } } } },
  decidedBy: { select: { id: true, user: { select: { fullName: true } } } },
  media: {
    orderBy: { position: 'asc' },
    select: {
      position: true,
      media: { select: { id: true, originalName: true, width: true, height: true, jpegSizeBytes: true, archived: true } },
    },
  },
  targets: {
    orderBy: { id: 'asc' },
    include: { account: { select: { id: true, platform: true, name: true, username: true, status: true, simulated: true } } },
  },
} satisfies Prisma.SocialPostInclude;
export type PostRow = Prisma.SocialPostGetPayload<{ include: typeof POST_INCLUDE }>;

export const DEFAULT_SOCIAL_SETTINGS = { postApproval: 'ALWAYS' as SocialApprovalMode, latePublishMinutes: 120, publishMaxAttempts: 6 };

/** Changes to these send a submitted or approved post back for approval. */
const CONTENT_FIELDS = [
  'caption',
  'captionFacebook',
  'captionInstagram',
  'hashtags',
  'mediaIds',
  'accountIds',
  'scheduledAt',
  'projectId',
] as const;
/** A submitted post may be a minute in the past by the time it is approved; more than that is refused. */
const PAST_GRACE_MS = 60_000;

export async function socialSettings(tx: Tx, organizationId: string) {
  const s = await tx.socialSettings.findUnique({ where: { organizationId } });
  return s ?? { ...DEFAULT_SOCIAL_SETTINGS, version: 0, updatedAt: null as Date | null };
}

/**
 * Scheduled posts (ADR 0035): prepared, checked, approved by a second person when needed, and then
 * published to each account by the publisher job. Every change is audited in the same transaction.
 */
@Injectable()
export class SocialPostsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(ctx: TenantContext, q: D.PostQuery) {
    return this.db.tenant(ctx, (tx) => {
      const where: Prisma.SocialPostWhereInput = {
        organizationId: ctx.organizationId,
        ...(q.status ? { status: q.status } : {}),
        ...(q.projectId ? { projectId: q.projectId } : {}),
        ...(q.campaignId ? { campaignId: q.campaignId } : {}),
        ...(q.accountId ? { targets: { some: { accountId: q.accountId } } } : {}),
        ...(q.from || q.to
          ? { scheduledAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lt: new Date(q.to) } : {}) } }
          : {}),
        ...(q.waitingForMe
          ? {
              status: 'WAITING_APPROVAL' as const,
              authorId: { not: ctx.membershipId },
              OR: [{ submittedById: null }, { submittedById: { not: ctx.membershipId } }],
            }
          : {}),
      };
      if (q.waitingForMe && !ctx.permissions.has('social:approve')) return Promise.resolve([]);
      return tx.socialPost.findMany({
        where,
        include: POST_INCLUDE,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
    });
  }

  /** A post with the result of every check as things stand now. */
  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const post = await this.visible(tx, ctx, id);
      return { post, checks: await this.runChecks(tx, ctx.organizationId, post) };
    });
  }

  create(ctx: TenantContext, dto: D.CreatePostDto) {
    return this.db.tenant(ctx, async (tx) => {
      await this.checkRefs(tx, ctx, dto);
      await this.checkMedia(tx, ctx, dto.mediaIds);
      if (dto.accountIds.length) await this.checkAccounts(tx, ctx, dto.accountIds, dto.projectId ?? null);
      const settings = await socialSettings(tx, ctx.organizationId);
      const hashtags = normalizeHashtags(dto.hashtags ?? []);
      const offerDetected = this.offer(dto.caption, dto.captionFacebook, dto.captionInstagram, hashtags);
      const post = await tx.socialPost.create({
        data: {
          organizationId: ctx.organizationId,
          projectId: dto.projectId ?? null,
          campaignId: dto.campaignId ?? null,
          festivalId: dto.festivalId ?? null,
          caption: dto.caption,
          captionFacebook: dto.captionFacebook ?? null,
          captionInstagram: dto.captionInstagram ?? null,
          hashtags,
          scheduledAt: new Date(dto.scheduledAt),
          offerDetected,
          needsApproval: needsApproval(settings.postApproval, { projectId: dto.projectId ?? null, offerDetected }),
          authorId: ctx.membershipId,
        },
      });
      await this.setMedia(tx, ctx, post.id, dto.mediaIds);
      await this.setTargets(tx, ctx, post.id, dto.accountIds);
      const row = await this.visible(tx, ctx, post.id);
      await this.audit.record(tx, ctx, {
        action: 'social_post.created',
        entityType: 'social_post',
        entityId: post.id,
        after: snapshot(row),
      });
      return { post: row, checks: await this.runChecks(tx, ctx.organizationId, row) };
    });
  }

  /**
   * Changes a post that has not started publishing. A change to what goes out (text, images, accounts,
   * time or project) after it was submitted sends it back for approval when it needs one.
   */
  update(ctx: TenantContext, id: string, dto: D.UpdatePostDto, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lock(tx, ctx, id, expectedVersion);
      if (!EDITABLE.includes(before.status)) throw businessRule('POST_LOCKED', `A ${statusText(before.status)} post cannot be changed`);
      this.checkOwn(ctx, before);
      await this.checkRefs(tx, ctx, dto);
      if (dto.mediaIds) await this.checkMedia(tx, ctx, dto.mediaIds);
      const projectId = dto.projectId === undefined ? before.projectId : dto.projectId;
      const accountIds = dto.accountIds ?? before.targets.map((t) => t.accountId);
      if ((dto.accountIds || dto.projectId !== undefined) && accountIds.length) {
        // Accounts already on the post were allowed when they were added; new ones must be open to this member.
        const added = accountIds.filter((a) => !before.targets.some((t) => t.accountId === a));
        await this.checkAccounts(tx, ctx, accountIds, projectId, added);
      }
      const hashtags = dto.hashtags ? normalizeHashtags(dto.hashtags) : before.hashtags;
      const caption = dto.caption ?? before.caption;
      const captionFacebook = dto.captionFacebook === undefined ? before.captionFacebook : dto.captionFacebook;
      const captionInstagram = dto.captionInstagram === undefined ? before.captionInstagram : dto.captionInstagram;
      const offerDetected = this.offer(caption, captionFacebook, captionInstagram, hashtags);
      const settings = await socialSettings(tx, ctx.organizationId);
      const contentChanged = CONTENT_FIELDS.some((f) => {
        if (f === 'mediaIds') return !!dto.mediaIds && dto.mediaIds.join() !== before.media.map((m) => m.media.id).join();
        if (f === 'accountIds')
          return (
            !!dto.accountIds &&
            [...dto.accountIds].sort().join() !==
              before.targets
                .map((t) => t.accountId)
                .sort()
                .join()
          );
        if (f === 'scheduledAt') return !!dto.scheduledAt && new Date(dto.scheduledAt).getTime() !== before.scheduledAt.getTime();
        if (f === 'hashtags') return !!dto.hashtags && hashtags.join() !== before.hashtags.join();
        const v = (dto as Record<string, unknown>)[f];
        return v !== undefined && v !== (before as unknown as Record<string, unknown>)[f];
      });
      const need = needsApproval(settings.postApproval, { projectId, offerDetected });
      const submitted = before.status !== 'DRAFT';
      await tx.socialPost.update({
        where: { id },
        data: {
          projectId,
          campaignId: dto.campaignId,
          festivalId: dto.festivalId,
          caption,
          captionFacebook,
          captionInstagram,
          hashtags,
          scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : undefined,
          offerDetected,
          needsApproval: need,
          version: { increment: 1 },
          // Changed after submitting: the change is now this member's, and any approval is void.
          // (Back to draft for a moment; the status it ends in is set just below.)
          ...(submitted && contentChanged
            ? {
                status: 'DRAFT',
                submittedById: ctx.membershipId,
                submittedAt: new Date(),
                decidedById: null,
                decidedAt: null,
                decisionNote: null,
              }
            : {}),
        },
      });
      if (dto.mediaIds) await this.setMedia(tx, ctx, id, dto.mediaIds);
      if (dto.accountIds) await this.setTargets(tx, ctx, id, dto.accountIds);
      let row = await this.visible(tx, ctx, id);
      if (submitted && contentChanged) {
        const errors = (await this.runChecks(tx, ctx.organizationId, row)).filter((c) => c.level === 'error');
        if (errors.length || this.inPast(row.scheduledAt)) {
          await this.moveTo(tx, ctx, row, 'DRAFT');
        } else if (need) {
          await this.moveTo(tx, ctx, row, 'WAITING_APPROVAL');
          await this.askApprovers(tx, ctx, row);
        } else {
          await this.schedule(tx, ctx, row);
        }
        row = await this.visible(tx, ctx, id);
      }
      await this.audit.record(tx, ctx, {
        action: 'social_post.updated',
        entityType: 'social_post',
        entityId: id,
        before: snapshot(before),
        after: { ...snapshot(row), sentBackForApproval: submitted && contentChanged && row.status === 'WAITING_APPROVAL' },
      });
      return { post: row, checks: await this.runChecks(tx, ctx.organizationId, row) };
    });
  }

  /** Submits a draft: every check must pass. It then waits for approval, or is scheduled if it needs none. */
  submit(ctx: TenantContext, id: string, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const post = await this.lock(tx, ctx, id, expectedVersion);
      if (post.status !== 'DRAFT') throw businessRule('NOT_A_DRAFT', `The post is already ${statusText(post.status)}`);
      this.checkOwn(ctx, post);
      if (!post.targets.length) throw businessRule('NO_ACCOUNTS', 'Choose at least one account');
      if (!ctx.permissions.has('social:publish')) throw forbidden('Submitting a post for publishing needs social:publish');
      await this.checkAccounts(
        tx,
        ctx,
        post.targets.map((t) => t.accountId),
        post.projectId,
      );
      if (this.inPast(post.scheduledAt)) throw businessRule('SCHEDULE_IN_PAST', 'Choose a time in the future');
      const checks = await this.runChecks(tx, ctx.organizationId, post);
      const errors = checks.filter((c) => c.level === 'error');
      if (errors.length) throw businessRule('CHECKS_FAILED', 'Fix the problems before submitting', { errors });
      const settings = await socialSettings(tx, ctx.organizationId);
      const need = needsApproval(settings.postApproval, { projectId: post.projectId, offerDetected: post.offerDetected });
      const rules = await tx.complianceRule.findMany({
        where: { organizationId: ctx.organizationId, active: true },
        select: { id: true, kind: true, value: true, projectId: true },
      });
      await tx.socialPost.update({
        where: { id },
        data: {
          needsApproval: need,
          submittedById: ctx.membershipId,
          submittedAt: new Date(),
          decidedById: null,
          decidedAt: null,
          decisionNote: null,
          ruleSnapshot: {
            postApproval: settings.postApproval,
            offerDetected: post.offerDetected,
            rules,
            checks,
          } as unknown as Prisma.InputJsonValue,
          version: { increment: 1 },
        },
      });
      let row = await this.visible(tx, ctx, id);
      if (need) {
        await this.moveTo(tx, ctx, row, 'WAITING_APPROVAL');
        await this.askApprovers(tx, ctx, row);
      } else {
        await this.schedule(tx, ctx, row);
      }
      row = await this.visible(tx, ctx, id);
      await this.audit.record(tx, ctx, {
        action: 'social_post.submitted',
        entityType: 'social_post',
        entityId: id,
        after: {
          status: row.status,
          needsApproval: need,
          postApproval: settings.postApproval,
          offerDetected: row.offerDetected,
          warnings: checks.length,
        },
      });
      return { post: row, checks };
    });
  }

  /** A second person approves: never the author or whoever last submitted or changed it (also checked by the database). */
  approve(ctx: TenantContext, id: string, dto: D.DecisionDto, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const post = await this.lock(tx, ctx, id, expectedVersion);
      if (post.status !== 'WAITING_APPROVAL')
        throw businessRule('NOT_WAITING', `The post is ${statusText(post.status)}, not waiting for approval`);
      this.checkNotOwn(ctx, post);
      if (this.inPast(post.scheduledAt))
        throw businessRule('SCHEDULE_IN_PAST', 'Its time has passed; send it back so a new time can be chosen');
      const checks = await this.runChecks(tx, ctx.organizationId, post);
      const errors = checks.filter((c) => c.level === 'error');
      if (errors.length) throw businessRule('CHECKS_FAILED', 'The post no longer passes its checks; send it back', { errors });
      await tx.socialPost.update({
        where: { id },
        data: { decidedById: ctx.membershipId, decidedAt: new Date(), decisionNote: dto.note || null, version: { increment: 1 } },
      });
      await this.schedule(tx, ctx, await this.visible(tx, ctx, id));
      const row = await this.visible(tx, ctx, id);
      await notifyMany(
        tx,
        ctx.organizationId,
        [post.authorId, post.submittedById].filter((m) => m !== ctx.membershipId),
        {
          kind: 'social.post_approved',
          title: 'Post approved and scheduled',
          body: excerpt(post.caption),
          link: `/social/posts/${id}`,
          entityType: 'social_post',
          entityId: id,
          dedupeKey: `social-post:${id}:approved:${row.version}`,
        },
      );
      await this.audit.record(tx, ctx, {
        action: 'social_post.approved',
        entityType: 'social_post',
        entityId: id,
        before: { status: post.status },
        after: {
          status: row.status,
          note: dto.note ?? null,
          scheduledAt: row.scheduledAt,
          accounts: row.targets.map((t) => ({ id: t.accountId, status: t.status })),
        },
      });
      return { post: row, checks };
    });
  }

  /** Sends a post back to its author with a reason, before it starts publishing. */
  sendBack(ctx: TenantContext, id: string, dto: D.SendBackDto, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const post = await this.lock(tx, ctx, id, expectedVersion);
      if (post.status !== 'WAITING_APPROVAL' && post.status !== 'SCHEDULED')
        throw businessRule('NOT_WAITING', `A ${statusText(post.status)} post cannot be sent back`);
      if (post.status === 'SCHEDULED' && post.targets.some((t) => t.status !== 'QUEUED' && t.status !== 'HELD'))
        throw businessRule('POST_LOCKED', 'Publishing has started');
      this.checkNotOwn(ctx, post);
      await tx.socialPost.update({
        where: { id },
        data: { decidedById: ctx.membershipId, decidedAt: new Date(), decisionNote: dto.reason, version: { increment: 1 } },
      });
      const row = await this.visible(tx, ctx, id);
      await this.moveTo(tx, ctx, row, 'DRAFT');
      await notifyMany(
        tx,
        ctx.organizationId,
        [post.authorId, post.submittedById].filter((m) => m !== ctx.membershipId),
        {
          kind: 'social.post_sent_back',
          title: 'Post sent back',
          body: dto.reason,
          link: `/social/posts/${id}`,
          entityType: 'social_post',
          entityId: id,
          dedupeKey: `social-post:${id}:sent-back:${row.version}`,
        },
      );
      await this.audit.record(tx, ctx, {
        action: 'social_post.sent_back',
        entityType: 'social_post',
        entityId: id,
        before: { status: post.status },
        after: { status: 'DRAFT', reason: dto.reason },
      });
      const after = await this.visible(tx, ctx, id);
      return { post: after, checks: await this.runChecks(tx, ctx.organizationId, after) };
    });
  }

  /** Cancels what has not gone out. Accounts already published stay published. */
  cancel(ctx: TenantContext, id: string, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const post = await this.lock(tx, ctx, id, expectedVersion);
      if (['PUBLISHED', 'CANCELLED', 'FAILED', 'PARTLY_PUBLISHED'].includes(post.status))
        throw businessRule('POST_FINISHED', `A ${statusText(post.status)} post cannot be cancelled`);
      this.checkOwn(ctx, post);
      if (post.targets.some((t) => t.status === 'PUBLISHING'))
        throw conflict('PUBLISHING_NOW', 'An account is publishing this post right now; try again in a minute');
      await tx.socialPostTarget.updateMany({
        where: { organizationId: ctx.organizationId, postId: id, status: { in: ['WAITING', 'QUEUED', 'HELD', 'FAILED', 'CHECK_NEEDED'] } },
        data: { status: 'CANCELLED', nextAttemptAt: null },
      });
      const published = post.targets.some((t) => t.status === 'PUBLISHED');
      await tx.socialPost.update({
        where: { id },
        data: { status: published ? 'PARTLY_PUBLISHED' : 'CANCELLED', cancelledAt: new Date(), version: { increment: 1 } },
      });
      await this.audit.record(tx, ctx, {
        action: 'social_post.cancelled',
        entityType: 'social_post',
        entityId: id,
        before: { status: post.status },
        after: { status: published ? 'PARTLY_PUBLISHED' : 'CANCELLED' },
      });
      const row = await this.visible(tx, ctx, id);
      return { post: row, checks: [] as CheckResult[] };
    });
  }

  /**
   * Tries a failed or held account again now. For a post Meta may already have made (CHECK_NEEDED) this
   * is the person saying it is not on the account; the publisher still checks with Meta first.
   */
  retryTarget(ctx: TenantContext, targetId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const t = await this.lockTarget(tx, ctx, targetId);
      if (!['FAILED', 'HELD', 'CHECK_NEEDED'].includes(t.status))
        throw businessRule('NOT_RETRYABLE', `This account is ${statusText(t.status)}`);
      if (['DRAFT', 'WAITING_APPROVAL', 'CANCELLED'].includes(t.post.status))
        throw businessRule('POST_NOT_APPROVED', 'The post is not approved');
      if (t.account.status !== 'CONNECTED') throw businessRule('ACCOUNT_NOT_CONNECTED', 'Reconnect the account first');
      await this.checkPoster(tx, ctx, t.accountId);
      await tx.socialPostTarget.update({
        where: { id: t.id },
        data: { status: 'QUEUED', attempts: 0, nextAttemptAt: new Date(), lastError: null },
      });
      if (['FAILED', 'PARTLY_PUBLISHED'].includes(t.post.status)) {
        await tx.socialPost.update({ where: { id: t.postId }, data: { status: 'PUBLISHING', version: { increment: 1 } } });
      }
      await refreshPostStatus(tx, ctx.organizationId, t.postId);
      await this.audit.record(tx, ctx, {
        action: 'social_post.target_retried',
        entityType: 'social_post',
        entityId: t.postId,
        before: { targetId, status: t.status, lastError: t.lastError },
        after: { targetId, status: 'QUEUED' },
      });
      return this.visible(tx, ctx, t.postId);
    });
  }

  /** For a post made by hand in the Meta app: marks the account published with the post's link. */
  markPublished(ctx: TenantContext, targetId: string, dto: D.MarkPublishedDto) {
    return this.db.tenant(ctx, async (tx) => {
      const t = await this.lockTarget(tx, ctx, targetId);
      if (!['FAILED', 'HELD', 'CHECK_NEEDED', 'QUEUED'].includes(t.status))
        throw businessRule('NOT_MARKABLE', `This account is ${statusText(t.status)}`);
      if (['DRAFT', 'WAITING_APPROVAL', 'CANCELLED'].includes(t.post.status))
        throw businessRule('POST_NOT_APPROVED', 'The post is not approved');
      await this.checkPoster(tx, ctx, t.accountId);
      await tx.socialPostTarget.update({
        where: { id: t.id },
        data: {
          status: 'PUBLISHED',
          manual: true,
          permalink: dto.permalink,
          markedById: ctx.membershipId,
          publishedAt: new Date(),
          nextAttemptAt: null,
        },
      });
      await refreshPostStatus(tx, ctx.organizationId, t.postId);
      await this.audit.record(tx, ctx, {
        action: 'social_post.marked_published',
        entityType: 'social_post',
        entityId: t.postId,
        before: { targetId, status: t.status },
        after: { targetId, status: 'PUBLISHED', manual: true, permalink: dto.permalink },
      });
      return this.visible(tx, ctx, t.postId);
    });
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  /** Queues every account whose account is connected, at the post's time; holds the rest for a person. */
  private async schedule(tx: Tx, ctx: TenantContext, post: PostRow) {
    await tx.socialPost.update({ where: { id: post.id }, data: { status: 'SCHEDULED', version: { increment: 1 } } });
    for (const t of post.targets) {
      const ok = t.account.status === 'CONNECTED';
      await tx.socialPostTarget.update({
        where: { id: t.id },
        data: ok
          ? { status: 'QUEUED', nextAttemptAt: post.scheduledAt, attempts: 0, lastError: null }
          : { status: 'HELD', nextAttemptAt: null, lastError: 'The account is not connected' },
      });
    }
    await refreshPostStatus(tx, ctx.organizationId, post.id);
  }

  private async moveTo(tx: Tx, ctx: TenantContext, post: PostRow, status: 'DRAFT' | 'WAITING_APPROVAL') {
    await tx.socialPost.update({ where: { id: post.id }, data: { status, version: { increment: 1 } } });
    await tx.socialPostTarget.updateMany({
      where: { organizationId: ctx.organizationId, postId: post.id, status: { in: ['QUEUED', 'HELD'] } },
      data: { status: 'WAITING', nextAttemptAt: null, lastError: null },
    });
  }

  private async askApprovers(tx: Tx, ctx: TenantContext, post: PostRow) {
    const approvers = (await membersWith(tx, ctx.organizationId, 'social:approve')).filter(
      (m) => m !== post.authorId && m !== ctx.membershipId && m !== post.submittedById,
    );
    await notifyMany(tx, ctx.organizationId, approvers, {
      kind: 'social.post_waiting_approval',
      title: post.offerDetected ? 'A post with a price or offer needs your approval' : 'A post needs your approval',
      body: excerpt(post.caption),
      link: `/social/posts/${post.id}`,
      entityType: 'social_post',
      entityId: post.id,
      dedupeKey: `social-post:${post.id}:approval:${post.version}`,
    });
  }

  async runChecks(tx: Tx, organizationId: string, post: PostRow): Promise<CheckResult[]> {
    const rules = await tx.complianceRule.findMany({ where: { organizationId, active: true } });
    const simulated = post.targets.filter((t) => t.status !== 'CANCELLED' && t.account.simulated);
    const notes: CheckResult[] = simulated.map((t) => ({
      level: 'warning',
      code: 'SIMULATED_ACCOUNT',
      platform: t.account.platform,
      message: `${t.account.name} is a simulated test account: nothing is posted to Facebook or Instagram`,
    }));
    return [
      ...checkPost({
        caption: post.caption,
        captionFacebook: post.captionFacebook,
        captionInstagram: post.captionInstagram,
        hashtags: post.hashtags,
        images: post.media.map((m) => m.media),
        platforms: post.targets.filter((t) => t.status !== 'CANCELLED').map((t) => t.account.platform),
        projectId: post.projectId,
        projectRera: post.project?.reraNumber ?? null,
        rules: rules.map((r) => ({ id: r.id, kind: r.kind, value: r.value, projectId: r.projectId })),
      }),
      ...notes,
    ];
  }

  private offer(caption: string, fb: string | null | undefined, ig: string | null | undefined, hashtags: string[]) {
    return [caption, fb ?? '', ig ?? '', hashtags.join(' ')].some((t) => mentionsPriceOrOffer(t));
  }

  private inPast(at: Date) {
    return at.getTime() < Date.now() - PAST_GRACE_MS;
  }

  private async setMedia(tx: Tx, ctx: TenantContext, postId: string, mediaIds: string[]) {
    await tx.socialPostMedia.deleteMany({ where: { organizationId: ctx.organizationId, postId } });
    await tx.socialPostMedia.createMany({
      data: mediaIds.map((mediaId, position) => ({ organizationId: ctx.organizationId, postId, mediaId, position })),
    });
  }

  private async setTargets(tx: Tx, ctx: TenantContext, postId: string, accountIds: string[]) {
    const existing = await tx.socialPostTarget.findMany({ where: { organizationId: ctx.organizationId, postId } });
    const remove = existing.filter((t) => !accountIds.includes(t.accountId));
    if (remove.length)
      await tx.socialPostTarget.deleteMany({ where: { organizationId: ctx.organizationId, id: { in: remove.map((r) => r.id) } } });
    const accounts = await tx.socialAccount.findMany({ where: { organizationId: ctx.organizationId, id: { in: accountIds } } });
    for (const a of accounts.filter((x) => !existing.some((t) => t.accountId === x.id))) {
      await tx.socialPostTarget.create({
        data: { organizationId: ctx.organizationId, postId, accountId: a.id, platform: a.platform, idempotencyKey: randomUUID() },
      });
    }
  }

  private async checkRefs(
    tx: Tx,
    ctx: TenantContext,
    dto: { projectId?: string | null; campaignId?: string | null; festivalId?: string | null },
  ) {
    const org = ctx.organizationId;
    if (dto.projectId && !(await tx.project.count({ where: { id: dto.projectId, organizationId: org } })))
      throw businessRule('INVALID_PROJECT', 'The project was not found');
    if (dto.campaignId && !(await tx.campaign.count({ where: { id: dto.campaignId, organizationId: org } })))
      throw businessRule('INVALID_CAMPAIGN', 'The campaign was not found');
    if (dto.festivalId && !(await tx.festivalDay.count({ where: { id: dto.festivalId, organizationId: org } })))
      throw businessRule('INVALID_FESTIVAL', 'The festival was not found');
  }

  private async checkMedia(tx: Tx, ctx: TenantContext, mediaIds: string[]) {
    const found = await tx.mediaAsset.findMany({
      where: { organizationId: ctx.organizationId, id: { in: mediaIds } },
      select: { id: true, archived: true },
    });
    if (found.length !== mediaIds.length) throw businessRule('INVALID_MEDIA', 'An image was not found in the media library');
    if (found.some((m) => m.archived)) throw businessRule('IMAGE_ARCHIVED', 'An image was archived; choose another');
  }

  /** Accounts a post may go to: connected (or awaiting reconnection), serving the project, and open to this member. */
  private async checkAccounts(
    tx: Tx,
    ctx: TenantContext,
    accountIds: string[],
    projectId: string | null,
    posterCheck: string[] = accountIds,
  ) {
    if (posterCheck.length && !ctx.permissions.has('social:publish')) throw forbidden('Choosing accounts needs social:publish');
    const accounts = await tx.socialAccount.findMany({
      where: { organizationId: ctx.organizationId, id: { in: accountIds } },
      include: { projects: { select: { projectId: true } }, posters: { select: { memberId: true } } },
    });
    if (accounts.length !== accountIds.length) throw businessRule('INVALID_ACCOUNT', 'An account was not found');
    for (const a of accounts) {
      if (a.status === 'DISCONNECTED') throw businessRule('ACCOUNT_DISCONNECTED', `${a.name} is disconnected`);
      if (posterCheck.includes(a.id) && a.posters.length && !a.posters.some((p) => p.memberId === ctx.membershipId))
        throw forbidden(`You are not one of the people who may post to ${a.name}`);
      if (projectId && a.projects.length && !a.projects.some((p) => p.projectId === projectId))
        throw businessRule('ACCOUNT_NOT_FOR_PROJECT', `${a.name} does not post for this project`);
    }
  }

  private async checkPoster(tx: Tx, ctx: TenantContext, accountId: string) {
    const posters = await tx.socialAccountPoster.findMany({
      where: { organizationId: ctx.organizationId, accountId },
      select: { memberId: true },
    });
    if (posters.length && !posters.some((p) => p.memberId === ctx.membershipId))
      throw forbidden('You are not one of the people who may post to this account');
  }

  /** With Own scope (Marketing Executive), only your own posts. */
  private checkOwn(ctx: TenantContext, post: { authorId: string }) {
    if (ctx.scope === 'OWN' && post.authorId !== ctx.membershipId) throw forbidden('You may only change your own posts');
  }

  private checkNotOwn(ctx: TenantContext, post: { authorId: string; submittedById: string | null }) {
    if (post.authorId === ctx.membershipId || post.submittedById === ctx.membershipId)
      throw forbidden('Someone other than the author, and whoever last changed it, must decide');
  }

  private async lock(tx: Tx, ctx: TenantContext, id: string, expectedVersion?: number) {
    await tx.$queryRaw`SELECT id FROM social_posts WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    const post = await this.visible(tx, ctx, id);
    if (expectedVersion !== undefined && post.version !== expectedVersion) throw staleVersion();
    return post;
  }

  private async lockTarget(tx: Tx, ctx: TenantContext, id: string) {
    const rows = await tx.$queryRaw<{ post_id: string }[]>`
      SELECT post_id FROM social_post_targets WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid`;
    if (!rows.length) throw notFound('Post account');
    await tx.$queryRaw`SELECT id FROM social_posts WHERE id = ${rows[0].post_id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM social_post_targets WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    const t = await tx.socialPostTarget.findFirst({
      where: { id, organizationId: ctx.organizationId },
      include: { post: true, account: true },
    });
    if (!t) throw notFound('Post account');
    return t;
  }

  async visible(tx: Tx, ctx: Pick<TenantContext, 'organizationId'>, id: string): Promise<PostRow> {
    const p = await tx.socialPost.findFirst({ where: { id, organizationId: ctx.organizationId }, include: POST_INCLUDE });
    if (!p) throw notFound('Post');
    return p;
  }
}

const excerpt = (s: string) => (s.length > 160 ? `${s.slice(0, 157)}…` : s);

const statusText = (s: string) => s.toLowerCase().replace(/_/g, ' ');

function snapshot(p: PostRow) {
  return {
    status: p.status,
    caption: p.caption,
    captionFacebook: p.captionFacebook,
    captionInstagram: p.captionInstagram,
    hashtags: p.hashtags,
    scheduledAt: p.scheduledAt,
    projectId: p.projectId,
    campaignId: p.campaignId,
    festivalId: p.festivalId,
    mediaIds: p.media.map((m) => m.media.id),
    accountIds: p.targets.map((t) => t.accountId),
    needsApproval: p.needsApproval,
    offerDetected: p.offerDetected,
  };
}

export type { SocialPostStatus };
