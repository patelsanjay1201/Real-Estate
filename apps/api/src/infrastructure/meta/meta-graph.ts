import { Injectable } from '@nestjs/common';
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
  ) {
    super(message);
  }
}

/** Meta error codes where retrying cannot succeed: bad or expired token, missing permission, unknown object. */
const PERMANENT_CODES = new Set([10, 100, 102, 190, 200, 210, 803]);
const TIMEOUT_MS = 10_000;

/**
 * Meta Graph API client: reads leads, subscribes a Page to the app's leadgen webhook, and sends
 * WhatsApp messages. The token
 * goes in the request only; it is never logged and never appears in an error message.
 */
@Injectable()
export class MetaGraph {
  readonly configured: boolean;
  /** WHATSAPP_PROVIDER=cloud: WhatsApp messages are received and sent through the Cloud API. */
  readonly whatsappConfigured: boolean;
  private readonly base: string;

  constructor(config: ConfigService) {
    this.configured = config.get<string>('META_LEADS_PROVIDER') === 'graph';
    this.whatsappConfigured = config.get<string>('WHATSAPP_PROVIDER') === 'cloud';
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
    const message = (body?.error?.message ?? `HTTP ${res.status}`).replace(/access_token=[^&\s]+/g, 'access_token=…').slice(0, 300);
    const permanent = (code !== undefined && PERMANENT_CODES.has(code)) || res.status === 401 || res.status === 403 || res.status === 404;
    throw new MetaGraphError(`Meta error${code !== undefined ? ` ${code}` : ''}: ${message}`, permanent);
  }
}
