import { Injectable } from '@nestjs/common';
import type { SocialGraph } from './social-graph';
import { ConfigService } from '@nestjs/config';

/** One lead as the Graph API returns it (GET /{leadgen-id}). */
export interface MetaLead {
  id: string;
  created_time?: string;
  ad_id?: string;
  form_id?: string;
  field_data?: { name?: string; values?: unknown[] }[];
}

/**
 * A Graph API failure. permanent: retrying will not help (token expired or without permission, lead
 * not found); the person has to fix something. Otherwise it is worth retrying later.
 */
export class MetaGraphError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
    /** Meta's error code, when it gave one. */
    readonly code?: number,
  ) {
    super(message);
  }

  /** The token is expired, revoked or lacks a permission: the account has to be reconnected. */
  get tokenProblem(): boolean {
    return this.code !== undefined && TOKEN_CODES.has(this.code);
  }
}

/** Meta error codes that mean the token no longer works for this: invalid or expired token, missing permission. */
const TOKEN_CODES = new Set([10, 102, 190, 200]);

/** A Facebook Page the person granted, with its Page token and linked Instagram professional account. */
export interface GrantedPage {
  id: string;
  name: string;
  accessToken: string;
  instagram: { id: string; username: string | null; name: string | null } | null;
}

/** What Meta says about a token (debug_token). */
export interface TokenInfo {
  valid: boolean;
  /** Null when the token does not expire. */
  expiresAt: Date | null;
  scopes: string[];
  userId: string | null;
}

/** Instagram's own count of API-published posts in the current 24 hours. */
export interface PublishingLimit {
  used: number;
  total: number;
}

/** The permissions Facebook Login asks for: list Pages, publish to Pages and Instagram (ADR 0035). */
export const SOCIAL_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'instagram_basic',
  'instagram_content_publish',
  'business_management',
] as const;

/** Meta error codes where retrying cannot succeed: bad or expired token, missing permission, unknown object. */
const PERMANENT_CODES = new Set([10, 100, 102, 190, 200, 210, 803]);
const TIMEOUT_MS = 10_000;

/**
 * Meta Graph API client: reads leads, subscribes a Page to the app's leadgen webhook, and sends
 * WhatsApp messages. The token
 * goes in the request only; it is never logged and never appears in an error message.
 */
@Injectable()
export class MetaGraph implements SocialGraph {
  readonly configured: boolean;
  /** WHATSAPP_PROVIDER=cloud: WhatsApp messages are received and sent through the Cloud API. */
  readonly whatsappConfigured: boolean;
  /** SOCIAL_PROVIDER=graph: Pages and Instagram accounts are connected and posts published through the Graph API. */
  readonly socialConfigured: boolean;
  readonly version: string;
  /** The real Graph API: never simulated. */
  readonly simulated = false;
  private readonly base: string;
  private readonly appId?: string;
  private readonly appSecret?: string;

  constructor(config: ConfigService) {
    this.configured = config.get<string>('META_LEADS_PROVIDER') === 'graph';
    this.whatsappConfigured = config.get<string>('WHATSAPP_PROVIDER') === 'cloud';
    this.socialConfigured = config.get<string>('SOCIAL_PROVIDER') === 'graph';
    this.version = config.get<string>('META_GRAPH_VERSION') ?? 'v25.0';
    this.appId = config.get<string>('META_APP_ID') || undefined;
    this.appSecret = config.get<string>('META_APP_SECRET') || undefined;
    this.base = `${(config.get<string>('META_GRAPH_URL') ?? 'https://graph.facebook.com').replace(/\/+$/, '')}/${config.get<string>('META_GRAPH_VERSION') ?? 'v25.0'}`;
  }

  async lead(leadgenId: string, token: string): Promise<MetaLead> {
    const q = new URLSearchParams({ fields: 'id,created_time,ad_id,form_id,field_data', access_token: token });
    const body = await this.call(`/${encodeURIComponent(leadgenId)}?${q}`, { method: 'GET' });
    if (!body || typeof body !== 'object' || typeof (body as MetaLead).id !== 'string')
      throw new MetaGraphError('Meta returned an unexpected lead', false);
    return body as MetaLead;
  }

  /** Makes Meta send this Page's leadgen events to the app's webhook. Needs a Page token with pages_manage_metadata. */
  async subscribePage(pageId: string, token: string): Promise<void> {
    const form = new URLSearchParams({ subscribed_fields: 'leadgen', access_token: token });
    const body = (await this.call(`/${encodeURIComponent(pageId)}/subscribed_apps`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    })) as { success?: boolean };
    if (body?.success !== true) throw new MetaGraphError('Meta did not confirm the subscription', false);
  }

  /**
   * Sends a WhatsApp text message from a business number (Cloud API). Free-form text is only
   * delivered inside the 24-hour customer service window. Returns the message id (wamid).
   */
  async sendWhatsAppText(phoneNumberId: string, token: string, to: string, text: string): Promise<string> {
    const body = (await this.call(`/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: to.replace(/^\+/, ''),
        type: 'text',
        text: { body: text, preview_url: false },
      }),
    })) as { messages?: { id?: unknown }[] } | null;
    const id = body?.messages?.[0]?.id;
    if (typeof id !== 'string' || !id) throw new MetaGraphError('WhatsApp did not return a message id', false);
    return id.slice(0, 200);
  }

  // ─── Social publishing (Milestone M2, ADR 0035) ───────────────────────────

  /** Whether Facebook Login can run: the app id and secret are set on the server. */
  get loginConfigured(): boolean {
    return this.socialConfigured && !!this.appId && !!this.appSecret;
  }

  /** The Facebook Login dialog address (www.facebook.com, not the Graph API). */
  loginDialogUrl(redirectUri: string, state: string, dialogBase = 'https://www.facebook.com'): string {
    const q = new URLSearchParams({
      client_id: this.requireApp().id,
      redirect_uri: redirectUri,
      state,
      response_type: 'code',
      scope: SOCIAL_SCOPES.join(','),
    });
    return `${dialogBase.replace(/\/+$/, '')}/${this.version}/dialog/oauth?${q}`;
  }

  /** Server-side code exchange, then a long-lived user token, so the Page tokens it gives do not expire. */
  async exchangeLoginCode(code: string, redirectUri: string): Promise<string> {
    const app = this.requireApp();
    const short = (await this.call(
      `/oauth/access_token?${new URLSearchParams({ client_id: app.id, client_secret: app.secret, redirect_uri: redirectUri, code })}`,
      { method: 'GET' },
    )) as { access_token?: unknown } | null;
    if (typeof short?.access_token !== 'string') throw new MetaGraphError('Meta did not return an access token', true);
    const long = (await this.call(
      `/oauth/access_token?${new URLSearchParams({
        grant_type: 'fb_exchange_token',
        client_id: app.id,
        client_secret: app.secret,
        fb_exchange_token: short.access_token,
      })}`,
      { method: 'GET' },
    )) as { access_token?: unknown } | null;
    if (typeof long?.access_token !== 'string') throw new MetaGraphError('Meta did not return a long-lived token', true);
    return long.access_token;
  }

  /** The Facebook user behind a user token. */
  async me(token: string): Promise<{ id: string; name: string | null }> {
    const b = (await this.get('/me?fields=id,name', token)) as { id?: unknown; name?: unknown } | null;
    if (typeof b?.id !== 'string') throw new MetaGraphError('Meta returned an unexpected user', false);
    return { id: b.id, name: typeof b.name === 'string' ? b.name : null };
  }

  /** The Pages a user granted, with Page tokens and linked Instagram professional accounts. */
  async grantedPages(userToken: string): Promise<GrantedPage[]> {
    const b = (await this.get(
      '/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}&limit=100',
      userToken,
    )) as { data?: unknown[] } | null;
    return (Array.isArray(b?.data) ? b.data : []).flatMap((raw) => {
      const p = raw as { id?: unknown; name?: unknown; access_token?: unknown; instagram_business_account?: Record<string, unknown> };
      if (typeof p.id !== 'string' || typeof p.access_token !== 'string') return [];
      const ig = p.instagram_business_account;
      return [
        {
          id: p.id,
          name: typeof p.name === 'string' ? p.name.slice(0, 200) : p.id,
          accessToken: p.access_token,
          instagram:
            ig && typeof ig.id === 'string'
              ? {
                  id: ig.id,
                  username: typeof ig.username === 'string' ? ig.username.slice(0, 100) : null,
                  name: typeof ig.name === 'string' ? ig.name.slice(0, 200) : null,
                }
              : null,
        },
      ];
    });
  }

  /** The Page a Page token belongs to (for a pasted token), with its linked Instagram account. */
  async pageOfToken(pageToken: string): Promise<Omit<GrantedPage, 'accessToken'>> {
    const b = (await this.get('/me?fields=id,name,instagram_business_account{id,username,name}', pageToken)) as {
      id?: unknown;
      name?: unknown;
      instagram_business_account?: Record<string, unknown>;
    } | null;
    if (typeof b?.id !== 'string') throw new MetaGraphError('Meta returned an unexpected Page', false);
    const ig = b.instagram_business_account;
    return {
      id: b.id,
      name: typeof b.name === 'string' ? b.name.slice(0, 200) : b.id,
      instagram:
        ig && typeof ig.id === 'string'
          ? {
              id: ig.id,
              username: typeof ig.username === 'string' ? ig.username.slice(0, 100) : null,
              name: typeof ig.name === 'string' ? ig.name.slice(0, 200) : null,
            }
          : null,
    };
  }

  /** Checks a token with the app's credentials: whether it works, when it expires and what it may do. */
  async debugToken(token: string): Promise<TokenInfo> {
    const app = this.requireApp();
    const b = (await this.call(`/debug_token?${new URLSearchParams({ input_token: token, access_token: `${app.id}|${app.secret}` })}`, {
      method: 'GET',
    })) as {
      data?: { is_valid?: unknown; expires_at?: unknown; data_access_expires_at?: unknown; scopes?: unknown; user_id?: unknown };
    } | null;
    const d = b?.data;
    if (!d) throw new MetaGraphError('Meta returned an unexpected token check', false);
    const exp = typeof d.expires_at === 'number' && d.expires_at > 0 ? new Date(d.expires_at * 1000) : null;
    return {
      valid: d.is_valid === true,
      expiresAt: exp,
      scopes: Array.isArray(d.scopes) ? d.scopes.filter((x): x is string => typeof x === 'string').slice(0, 50) : [],
      userId: typeof d.user_id === 'string' ? d.user_id : null,
    };
  }

  /** Facebook Page: one photo published with its caption. Returns the post id. */
  async pagePhoto(pageId: string, token: string, imageUrl: string, caption: string): Promise<string> {
    const b = (await this.post(`/${encodeURIComponent(pageId)}/photos`, token, { url: imageUrl, caption, published: 'true' })) as {
      id?: unknown;
      post_id?: unknown;
    } | null;
    const id = typeof b?.post_id === 'string' ? b.post_id : typeof b?.id === 'string' ? b.id : null;
    if (!id) throw new MetaGraphError('Meta did not return a post id', false);
    return id;
  }

  /** Facebook Page: one photo uploaded unpublished, to attach to a multi-photo post. Returns the photo id. */
  async pagePhotoUnpublished(pageId: string, token: string, imageUrl: string): Promise<string> {
    const b = (await this.post(`/${encodeURIComponent(pageId)}/photos`, token, { url: imageUrl, published: 'false' })) as {
      id?: unknown;
    } | null;
    if (typeof b?.id !== 'string') throw new MetaGraphError('Meta did not return a photo id', false);
    return b.id;
  }

  /** Facebook Page: a post with several photos already uploaded unpublished. Returns the post id. */
  async pageMultiPhotoPost(pageId: string, token: string, photoIds: string[], message: string): Promise<string> {
    const form: Record<string, string> = { message };
    photoIds.forEach((id, i) => (form[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id })));
    const b = (await this.post(`/${encodeURIComponent(pageId)}/feed`, token, form)) as { id?: unknown } | null;
    if (typeof b?.id !== 'string') throw new MetaGraphError('Meta did not return a post id', false);
    return b.id;
  }

  /** Facebook Page posts made since a moment, to find one Meta made but whose reply was lost. */
  async recentPagePosts(pageId: string, token: string, since: Date): Promise<{ id: string; message: string | null }[]> {
    const q = new URLSearchParams({
      fields: 'id,message,created_time',
      since: String(Math.floor(since.getTime() / 1000) - 60),
      limit: '25',
    });
    const b = (await this.get(`/${encodeURIComponent(pageId)}/published_posts?${q}`, token)) as { data?: unknown[] } | null;
    return (Array.isArray(b?.data) ? b.data : []).flatMap((raw) => {
      const p = raw as { id?: unknown; message?: unknown };
      return typeof p.id === 'string' ? [{ id: p.id, message: typeof p.message === 'string' ? p.message : null }] : [];
    });
  }

  /** Instagram: a media container for one image, or a carousel item. Returns the container id. */
  async igImageContainer(
    igId: string,
    token: string,
    imageUrl: string,
    opts: { caption?: string; carouselItem?: boolean },
  ): Promise<string> {
    const form: Record<string, string> = { image_url: imageUrl };
    if (opts.carouselItem) form.is_carousel_item = 'true';
    if (opts.caption !== undefined) form.caption = opts.caption;
    const b = (await this.post(`/${encodeURIComponent(igId)}/media`, token, form)) as { id?: unknown } | null;
    if (typeof b?.id !== 'string') throw new MetaGraphError('Instagram did not return a container id', false);
    return b.id;
  }

  /** Instagram: a carousel container over item containers. Returns the container id. */
  async igCarouselContainer(igId: string, token: string, children: string[], caption: string): Promise<string> {
    const b = (await this.post(`/${encodeURIComponent(igId)}/media`, token, {
      media_type: 'CAROUSEL',
      children: children.join(','),
      caption,
    })) as { id?: unknown } | null;
    if (typeof b?.id !== 'string') throw new MetaGraphError('Instagram did not return a container id', false);
    return b.id;
  }

  /** Instagram container processing: FINISHED, IN_PROGRESS, ERROR, EXPIRED or PUBLISHED. */
  async igContainerStatus(containerId: string, token: string): Promise<string> {
    const b = (await this.get(`/${encodeURIComponent(containerId)}?fields=status_code`, token)) as { status_code?: unknown } | null;
    return typeof b?.status_code === 'string' ? b.status_code : 'UNKNOWN';
  }

  /** Instagram: publishes a finished container. Returns the media id. */
  async igPublish(igId: string, token: string, containerId: string): Promise<string> {
    const b = (await this.post(`/${encodeURIComponent(igId)}/media_publish`, token, { creation_id: containerId })) as {
      id?: unknown;
    } | null;
    if (typeof b?.id !== 'string') throw new MetaGraphError('Instagram did not return a media id', false);
    return b.id;
  }

  /** Instagram's current publishing limit, read before each publish rather than fixed in code. */
  async igPublishingLimit(igId: string, token: string): Promise<PublishingLimit> {
    const b = (await this.get(`/${encodeURIComponent(igId)}/content_publishing_limit?fields=config,quota_usage`, token)) as {
      data?: { quota_usage?: unknown; config?: { quota_total?: unknown } }[];
    } | null;
    const d = b?.data?.[0];
    const used = typeof d?.quota_usage === 'number' ? d.quota_usage : 0;
    const total = typeof d?.config?.quota_total === 'number' ? d.config.quota_total : Number.POSITIVE_INFINITY;
    return { used, total };
  }

  /** Recent Instagram media, to find one Meta published but whose reply was lost. */
  async igRecentMedia(igId: string, token: string): Promise<{ id: string; caption: string | null; timestamp: string | null }[]> {
    const b = (await this.get(`/${encodeURIComponent(igId)}/media?fields=id,caption,timestamp&limit=25`, token)) as {
      data?: unknown[];
    } | null;
    return (Array.isArray(b?.data) ? b.data : []).flatMap((raw) => {
      const m = raw as { id?: unknown; caption?: unknown; timestamp?: unknown };
      return typeof m.id === 'string'
        ? [
            {
              id: m.id,
              caption: typeof m.caption === 'string' ? m.caption : null,
              timestamp: typeof m.timestamp === 'string' ? m.timestamp : null,
            },
          ]
        : [];
    });
  }

  /** The public link of a published post or media (permalink_url on Facebook, permalink on Instagram). */
  async permalink(objectId: string, token: string, platform: 'FACEBOOK_PAGE' | 'INSTAGRAM'): Promise<string | null> {
    const field = platform === 'INSTAGRAM' ? 'permalink' : 'permalink_url';
    try {
      const b = (await this.get(`/${encodeURIComponent(objectId)}?fields=${field}`, token)) as Record<string, unknown> | null;
      const v = b?.[field];
      return typeof v === 'string' && /^https:\/\//.test(v) ? v.slice(0, 1000) : null;
    } catch {
      return null; // The post is out; a missing link is not a failure.
    }
  }

  /** Stops the Page's webhooks to this app. */
  async unsubscribePage(pageId: string, token: string): Promise<void> {
    await this.call(`/${encodeURIComponent(pageId)}/subscribed_apps`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
  }

  /** Takes back every permission the person gave the app (Facebook Login). */
  async revoke(userId: string, token: string): Promise<void> {
    await this.call(`/${encodeURIComponent(userId)}/permissions`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
  }

  private requireApp() {
    if (!this.appId || !this.appSecret) throw new MetaGraphError('META_APP_ID and META_APP_SECRET are not set on the server', true);
    return { id: this.appId, secret: this.appSecret };
  }

  private get(path: string, token: string) {
    return this.call(path, { method: 'GET', headers: { authorization: `Bearer ${token}` } });
  }

  private post(path: string, token: string, form: Record<string, string>) {
    return this.call(path, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Bearer ${token}` },
      body: new URLSearchParams(form).toString(),
    });
  }

  private async call(path: string, init: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(this.base + path, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      // Network failure or timeout. The message of a fetch error can contain the URL, so it is not passed on.
      throw new MetaGraphError(
        e instanceof Error && e.name === 'TimeoutError' ? 'Meta did not answer in time' : 'Could not reach Meta',
        false,
      );
    }
    const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
    if (res.ok) return body;
    const code = body?.error?.code;
    const message = (body?.error?.message ?? `HTTP ${res.status}`)
      .replace(/access_token=[^&\s]+/g, 'access_token=…')
      .replace(/client_secret=[^&\s]+/g, 'client_secret=…')
      .slice(0, 300);
    const permanent = (code !== undefined && PERMANENT_CODES.has(code)) || res.status === 401 || res.status === 403 || res.status === 404;
    throw new MetaGraphError(`Meta error${code !== undefined ? ` ${code}` : ''}: ${message}`, permanent, code);
  }
}
