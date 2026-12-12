/** One customer message from a WhatsApp Cloud API webhook. */
export interface WaInbound {
  phoneNumberId: string;
  /** The sender's WhatsApp id: their number in international form without the plus. */
  waId: string;
  profileName: string | null;
  wamid: string;
  at: Date;
  type: string;
  body: string;
}

/** A delivery update for a message the business sent. */
export interface WaStatus {
  phoneNumberId: string;
  wamid: string;
  status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  at: Date;
  error: string | null;
}

const STATUS = { sent: 'SENT', delivered: 'DELIVERED', read: 'READ', failed: 'FAILED' } as const;
const MAX_BODY = 4096;

const str = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const digits = (v: unknown) => (typeof v === 'string' && /^\d{1,30}$/.test(v) ? v : null);

/** Unix seconds as a date; the time of receipt when missing or not believable. */
function when(v: unknown, now: Date): Date {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return now;
  const d = new Date(n * 1000);
  // A timestamp far in the future would keep the reply window open; never trust more than a minute ahead.
  return d.getTime() > now.getTime() + 60_000 ? now : d;
}

/**
 * What a message says, as text. Text is kept in full; other kinds keep their caption or a label,
 * since media is not downloaded (yet).
 */
export function messageText(m: Record<string, unknown>): { type: string; body: string } {
  const type = str(m.type, 40) ?? 'unknown';
  const part = (m[type] ?? {}) as Record<string, unknown>;
  let body: string | null = null;
  switch (type) {
    case 'text':
      body = str(part.body, MAX_BODY);
      break;
    case 'image':
    case 'video':
    case 'document':
      body = [`[${type}]`, str(part.filename, 200), str(part.caption, 1000)].filter(Boolean).join(' ');
      break;
    case 'button':
      body = str(part.text, 1000);
      break;
    case 'interactive': {
      const reply = (part.button_reply ?? part.list_reply ?? {}) as Record<string, unknown>;
      body = str(reply.title, 1000);
      break;
    }
    case 'location': {
      const lat = typeof part.latitude === 'number' ? part.latitude : null;
      const lng = typeof part.longitude === 'number' ? part.longitude : null;
      body = ['[location]', str(part.name, 200), str(part.address, 300), lat !== null && lng !== null ? `${lat},${lng}` : null]
        .filter(Boolean)
        .join(' ');
      break;
    }
  }
  return { type, body: body ?? `[${type}]` };
}

/**
 * The messages and statuses in a webhook body of object whatsapp_business_account, field messages.
 * Anything else is skipped. Sizes are capped, so a large body cannot make the server do unbounded work.
 */
export function readWhatsAppWebhook(body: unknown, now = new Date()): { messages: WaInbound[]; statuses: WaStatus[] } {
  const out = { messages: [] as WaInbound[], statuses: [] as WaStatus[] };
  const b = body as { object?: unknown; entry?: unknown };
  if (b?.object !== 'whatsapp_business_account' || !Array.isArray(b.entry)) return out;
  for (const entry of b.entry.slice(0, 50)) {
    const changes = (entry as { changes?: unknown })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const c of changes.slice(0, 50)) {
      const ch = c as { field?: unknown; value?: Record<string, unknown> };
      if (ch?.field !== 'messages' || !ch.value) continue;
      const v = ch.value;
      const phoneNumberId = digits((v.metadata as Record<string, unknown> | undefined)?.phone_number_id);
      if (!phoneNumberId) continue;
      const contacts = Array.isArray(v.contacts) ? (v.contacts as Record<string, unknown>[]).slice(0, 50) : [];
      const nameOf = (waId: string) => {
        const c = contacts.find((x) => x?.wa_id === waId);
        return str((c?.profile as Record<string, unknown> | undefined)?.name, 120);
      };
      for (const m of (Array.isArray(v.messages) ? (v.messages as Record<string, unknown>[]) : []).slice(0, 100)) {
        const waId = digits(m?.from);
        const wamid = str(m?.id);
        if (!waId || !wamid) continue;
        out.messages.push({ phoneNumberId, waId, profileName: nameOf(waId), wamid, at: when(m.timestamp, now), ...messageText(m) });
      }
      for (const s of (Array.isArray(v.statuses) ? (v.statuses as Record<string, unknown>[]) : []).slice(0, 100)) {
        const wamid = str(s?.id);
        const status = STATUS[s?.status as keyof typeof STATUS];
        if (!wamid || !status) continue;
        const errs = Array.isArray(s.errors) ? (s.errors as Record<string, unknown>[]) : [];
        const error = errs.length
          ? errs
              .slice(0, 3)
              .map((e) =>
                [
                  typeof e?.code === 'number' || typeof e?.code === 'string' ? String(e.code) : null,
                  str(e?.title, 200) ?? str(e?.message, 200),
                ]
                  .filter(Boolean)
                  .join(' '),
              )
              .join('; ')
              .slice(0, 500)
          : null;
        out.statuses.push({ phoneNumberId, wamid, status, at: when(s.timestamp, now), error });
      }
    }
  }
  return out;
}

/** Delivery states only move forward. A failure is accepted unless the message was already delivered or read. */
const RANK = { SENDING: 0, SENT: 1, DELIVERED: 2, READ: 3 } as const;
export function statusMovesForward(current: string, next: WaStatus['status']): boolean {
  if (current === 'FAILED' || current === 'RECEIVED') return false;
  const cur = RANK[current as keyof typeof RANK] ?? 0;
  if (next === 'FAILED') return cur < RANK.DELIVERED;
  return RANK[next] > cur;
}
