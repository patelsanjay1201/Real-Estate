import { createHash, randomBytes, randomInt } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { MetaGraphError, SOCIAL_SCOPES, type GrantedPage, type PublishingLimit, type TokenInfo } from './meta-graph';
import { SocialGraph } from './social-graph';

/** What the simulator recorded for one "published" post: exactly what Meta would have received. */
export interface SimulatedPost {
  id: string;
  platform: 'FACEBOOK_PAGE' | 'INSTAGRAM';
  /** The Page or Instagram account id it went to. */
  accountExternalId: string;
  message: string | null;
  images: { contentType: string; bytes: number }[];
  createdAt: string;
}

/** The test accounts the simulated Facebook Login offers. Ids are numeric like Meta's, in a range Meta does not use for Pages. */
export const SIMULATED_PAGES = [
  {
    id: '990000000000001',
    name: 'Test Page 1 (simulated)',
    instagram: { id: '990000000000101', username: 'test_account_simulated', name: 'Test Instagram (simulated)' },
  },
  { id: '990000000000002', name: 'Test Page 2 (simulated)', instagram: null },
] as const;
const SIMULATED_USER = { id: '990000000000900', name: 'Test user (simulated)' };

const PREFIX = 'SIMULATED-';
/** Put this in a caption to make the simulator refuse that post once with a temporary error, to see a retry. */
export const SIMULATE_FAILURE_TAG = '#simulate_failure';
const KEEP_S = 30 * 24 * 3600;
const IMAGE_TIMEOUT_MS = 10_000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * SOCIAL_PROVIDER=simulator (ADR 0038): a stand-in for Meta's Graph API inside the server, so the whole
 * flow (connect, prepare, approve, publish, check tokens, disconnect) can be tried with test data. It
 * talks to nothing outside the server. It does fetch each image from its signed link like Meta does, so
 * PUBLIC_API_URL and the signed links are tested too. Tokens it issues start with SIMULATED- and it
 * refuses any other token, so a real token never reaches it and its tokens never work on Meta.
 * What it "publishes" is kept in Redis for 30 days, to show what Meta would have received.
 */
export class SimulatedSocialGraph extends SocialGraph {
  readonly socialConfigured = true;
  readonly simulated = true;
  readonly version = 'simulator';
  readonly loginConfigured = true;
  private readonly logger = new Logger('SocialSimulator');

  constructor(private readonly redis: Redis) {
    super();
  }

  /** Skips Facebook: straight back to the app's return page with a simulated code. */
  loginDialogUrl(redirectUri: string, state: string): string {
    const q = new URLSearchParams({ code: `${PREFIX}CODE-${randomBytes(12).toString('hex')}`, state, simulated: '1' });
    return `${redirectUri}?${q}`;
  }

  exchangeLoginCode(code: string): Promise<string> {
    if (!code.startsWith(`${PREFIX}CODE-`)) return Promise.reject(new MetaGraphError('Not a simulator login code', true, 100));
    return Promise.resolve(`${PREFIX}USER-${randomBytes(16).toString('hex')}`);
  }

  me(token: string): Promise<{ id: string; name: string | null }> {
    this.check(token);
    return Promise.resolve({ ...SIMULATED_USER });
  }

  grantedPages(userToken: string): Promise<GrantedPage[]> {
    this.check(userToken);
    return Promise.resolve(
      SIMULATED_PAGES.map((p) => ({
        id: p.id,
        name: p.name,
        accessToken: `${PREFIX}PAGE-${p.id}-${randomBytes(12).toString('hex')}`,
        instagram: p.instagram ? { ...p.instagram } : null,
      })),
    );
  }

  pageOfToken(pageToken: string): Promise<Omit<GrantedPage, 'accessToken'>> {
    this.check(pageToken);
    const page = SIMULATED_PAGES.find((p) => pageToken.startsWith(`${PREFIX}PAGE-${p.id}-`));
    if (!page) return Promise.reject(new MetaGraphError('This simulator token is not a Page token', true, 190));
    return Promise.resolve({ id: page.id, name: page.name, instagram: page.instagram ? { ...page.instagram } : null });
  }

  debugToken(token: string): Promise<TokenInfo> {
    const valid = token.startsWith(PREFIX);
    return Promise.resolve({ valid, expiresAt: null, scopes: valid ? [...SOCIAL_SCOPES] : [], userId: valid ? SIMULATED_USER.id : null });
  }

  async pagePhoto(pageId: string, token: string, imageUrl: string, caption: string): Promise<string> {
    this.check(token);
    await this.maybeFail(caption);
    const image = await this.fetchImage(imageUrl);
    return this.record({ platform: 'FACEBOOK_PAGE', accountExternalId: pageId, message: caption, images: [image] }, `${pageId}_`);
  }

  async pagePhotoUnpublished(pageId: string, token: string, imageUrl: string): Promise<string> {
    this.check(token);
    const image = await this.fetchImage(imageUrl);
    const id = digits();
    await this.redis.set(this.key('photo', id), JSON.stringify(image), 'EX', KEEP_S);
    return id;
  }

  async pageMultiPhotoPost(pageId: string, token: string, photoIds: string[], message: string): Promise<string> {
    this.check(token);
    await this.maybeFail(message);
    const images = await Promise.all(photoIds.map((id) => this.stored<SimulatedPost['images'][number]>('photo', id)));
    return this.record({ platform: 'FACEBOOK_PAGE', accountExternalId: pageId, message, images }, `${pageId}_`);
  }

  async recentPagePosts(pageId: string, token: string, since: Date): Promise<{ id: string; message: string | null }[]> {
    this.check(token);
    return (await this.feed(pageId))
      .filter((p) => Date.parse(p.createdAt) >= since.getTime() - 60_000)
      .map((p) => ({ id: p.id, message: p.message }));
  }

  async igImageContainer(
    igId: string,
    token: string,
    imageUrl: string,
    opts: { caption?: string; carouselItem?: boolean },
  ): Promise<string> {
    this.check(token);
    const image = await this.fetchImage(imageUrl);
    const id = digits();
    await this.redis.set(this.key('container', id), JSON.stringify({ igId, caption: opts.caption ?? null, images: [image] }), 'EX', KEEP_S);
    return id;
  }

  async igCarouselContainer(igId: string, token: string, children: string[], caption: string): Promise<string> {
    this.check(token);
    const items = await Promise.all(children.map((c) => this.stored<{ images: SimulatedPost['images'] }>('container', c)));
    const id = digits();
    await this.redis.set(
      this.key('container', id),
      JSON.stringify({ igId, caption, images: items.flatMap((i) => i.images) }),
      'EX',
      KEEP_S,
    );
    return id;
  }

  async igContainerStatus(containerId: string, token: string): Promise<string> {
    this.check(token);
    await this.stored('container', containerId);
    return (await this.redis.get(this.key('used', containerId))) ? 'PUBLISHED' : 'FINISHED';
  }

  async igPublish(igId: string, token: string, containerId: string): Promise<string> {
    this.check(token);
    const c = await this.stored<{ igId: string; caption: string | null; images: SimulatedPost['images'] }>('container', containerId);
    if (c.igId !== igId) throw new MetaGraphError('The container belongs to another Instagram account', true, 100);
    await this.maybeFail(c.caption ?? '');
    if (!(await this.redis.set(this.key('used', containerId), '1', 'EX', KEEP_S, 'NX')))
      throw new MetaGraphError('The container was already published', true, 9007);
    return this.record({ platform: 'INSTAGRAM', accountExternalId: igId, message: c.caption, images: c.images }, '');
  }

  async igPublishingLimit(igId: string, token: string): Promise<PublishingLimit> {
    this.check(token);
    const dayAgo = Date.now() - 24 * 3600_000;
    return { used: (await this.feed(igId)).filter((p) => Date.parse(p.createdAt) >= dayAgo).length, total: 100 };
  }

  async igRecentMedia(igId: string, token: string): Promise<{ id: string; caption: string | null; timestamp: string | null }[]> {
    this.check(token);
    return (await this.feed(igId)).map((p) => ({ id: p.id, caption: p.message, timestamp: p.createdAt }));
  }

  /** There is no page on Facebook or Instagram to link to. */
  permalink(_objectId: string, token: string): Promise<string | null> {
    this.check(token);
    return Promise.resolve(null);
  }

  unsubscribePage(_pageId: string, token: string): Promise<void> {
    this.check(token);
    return Promise.resolve();
  }

  revoke(_userId: string, token: string): Promise<void> {
    this.check(token);
    return Promise.resolve();
  }

  /** What the simulator "published" to one account, newest first. */
  async feed(accountExternalId: string): Promise<SimulatedPost[]> {
    const raw = await this.redis.lrange(this.key('feed', accountExternalId), 0, 199);
    return raw.map((r) => JSON.parse(r) as SimulatedPost);
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private check(token: string) {
    if (!token.startsWith(PREFIX)) throw new MetaGraphError('The simulator only accepts tokens it issued', true, 190);
  }

  private key(kind: string, id: string) {
    return `social-sim:${kind}:${id}`;
  }

  private async stored<T>(kind: string, id: string): Promise<T> {
    const raw = await this.redis.get(this.key(kind, id));
    if (!raw) throw new MetaGraphError(`Unknown ${kind} ${id}`, true, 100);
    return JSON.parse(raw) as T;
  }

  /** Once per caption, when it carries the failure tag: a temporary error, as Meta sometimes gives. */
  private async maybeFail(caption: string) {
    if (!caption.toLowerCase().includes(SIMULATE_FAILURE_TAG)) return;
    const first = await this.redis.set(this.key('failed', hash(caption)), '1', 'EX', KEEP_S, 'NX');
    if (first) throw new MetaGraphError('Simulated temporary error (the caption asked for one)', false, 2);
  }

  /** Fetches the image like Meta does: it must be a reachable JPEG no larger than Instagram's limit. */
  private async fetchImage(url: string): Promise<{ contentType: string; bytes: number }> {
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
    } catch {
      this.logger.warn('Simulator could not fetch a post image from PUBLIC_API_URL');
      throw new MetaGraphError('The simulator could not fetch the image; check that PUBLIC_API_URL reaches this API', false, 9004);
    }
    if (!res.ok) throw new MetaGraphError(`The image link answered ${res.status}`, false, 9004);
    const contentType = res.headers.get('content-type') ?? '';
    const bytes = (await res.arrayBuffer()).byteLength;
    if (contentType !== 'image/jpeg' || bytes === 0 || bytes > MAX_IMAGE_BYTES)
      throw new MetaGraphError('The image link did not give a JPEG Meta would accept', true, 36003);
    return { contentType, bytes };
  }

  private async record(p: Omit<SimulatedPost, 'id' | 'createdAt'>, idPrefix: string): Promise<string> {
    const post: SimulatedPost = { ...p, id: `${idPrefix}${digits()}`, createdAt: new Date().toISOString() };
    const k = this.key('feed', p.accountExternalId);
    await this.redis.multi().lpush(k, JSON.stringify(post)).ltrim(k, 0, 199).expire(k, KEEP_S).exec();
    return post.id;
  }
}

const digits = () => `${randomInt(1e7, 1e8)}${randomInt(1e7, 1e8)}`;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
