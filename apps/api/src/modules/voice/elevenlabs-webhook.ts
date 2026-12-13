import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * ElevenLabs Agents post-call webhooks. Formats from ElevenLabs' documentation and its SDK
 * (@elevenlabs/elevenlabs-js 2.x): header `ElevenLabs-Signature: t=<unix seconds>,v0=<hex>`, where
 * the hex is HMAC-SHA256 of `<t>.<raw body>` with the workspace's webhook secret, and a 30-minute
 * tolerance on t.
 */
export const SIGNATURE_TOLERANCE_S = 30 * 60;

export function elevenLabsSignatureValid(raw: Buffer, header: string | undefined, secret: string, now = Date.now()): boolean {
  if (!header) return false;
  const parts = header.split(',').map((p) => p.trim());
  const t = parts.find((p) => p.startsWith('t='))?.slice(2);
  const v0 = parts.find((p) => p.startsWith('v0='))?.slice(3);
  if (!t || !/^\d{1,12}$/.test(t) || !v0) return false;
  const ts = Number(t);
  // Too old is a replay; far in the future is not believable either.
  if (ts * 1000 < now - SIGNATURE_TOLERANCE_S * 1000 || ts * 1000 > now + 5 * 60_000) return false;
  const expected = createHmac('sha256', secret)
    .update(`${t}.${raw.toString('utf8')}`)
    .digest('hex');
  const a = Buffer.from(v0.toLowerCase());
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type Outcome = 'ANSWERED' | 'VOICEMAIL' | 'BUSY' | 'NO_ANSWER' | 'FAILED' | 'UNKNOWN';

/** A finished call, as the agent reported it. Everything from `analysis` is AI-written. */
export interface AgentCall {
  kind: 'call';
  agentId: string;
  conversationId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  outcome: Outcome;
  customerNumber: string;
  agentNumber: string | null;
  startedAt: Date;
  durationSeconds: number;
  summary: string | null;
  collected: Record<string, { value: string | number | boolean | null; rationale: string | null }>;
  transcript: { role: string; message: string; at: number | null }[];
}

/** An outbound call the agent could not place or that was not picked up. */
export interface AgentCallFailure {
  kind: 'failure';
  agentId: string;
  conversationId: string;
  outcome: Outcome;
  customerNumber: string;
  agentNumber: string | null;
  startedAt: Date;
}

export type AgentEvent = AgentCall | AgentCallFailure | { kind: 'other'; agentId: string | null; reason: string };

const str = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const num = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? Number(v) : null;
const RESULT: Record<string, Outcome> = {
  answered: 'ANSWERED',
  voicemail: 'VOICEMAIL',
  busy: 'BUSY',
  no_answer: 'NO_ANSWER',
  failed: 'FAILED',
};
const FAILURE: Record<string, Outcome> = { busy: 'BUSY', 'no-answer': 'NO_ANSWER', no_answer: 'NO_ANSWER' };

function when(v: unknown, now: Date) {
  const n = num(v);
  if (n === null || n <= 0) return now;
  const d = new Date(n * 1000);
  return d.getTime() > now.getTime() + 60_000 ? now : d;
}

/** Just the agent id, to find the source (and its secret) before the signature can be checked. */
export function agentIdOf(body: unknown): string | null {
  const id = (body as { data?: { agent_id?: unknown } })?.data?.agent_id;
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : null;
}

export function readAgentEvent(body: unknown, now = new Date()): AgentEvent {
  const b = (body ?? {}) as { type?: unknown; event_timestamp?: unknown; data?: Record<string, unknown> };
  const d = b.data ?? {};
  const agentId = agentIdOf(body);
  const conversationId = str(d.conversation_id, 200);
  if (!agentId || !conversationId) return { kind: 'other', agentId, reason: 'no agent or conversation id' };

  if (b.type === 'call_initiation_failure') {
    const meta = (d.metadata ?? {}) as { type?: unknown; body?: Record<string, unknown> };
    const mb = meta.body ?? {};
    const to = str(mb.to_number, 40) ?? str(mb.To, 40);
    const from = str(mb.from_number, 40) ?? str(mb.From, 40);
    if (!to) return { kind: 'other', agentId, reason: 'no number' };
    return {
      kind: 'failure',
      agentId,
      conversationId,
      outcome: FAILURE[String(d.failure_reason)] ?? 'FAILED',
      customerNumber: to,
      agentNumber: from,
      startedAt: when(b.event_timestamp, now),
    };
  }
  if (b.type !== 'post_call_transcription') return { kind: 'other', agentId, reason: `type ${String(b.type).slice(0, 40)}` };

  const meta = (d.metadata ?? {}) as Record<string, unknown>;
  const pc = (meta.phone_call ?? null) as Record<string, unknown> | null;
  const customerNumber = str(pc?.external_number, 40);
  // A test call from the ElevenLabs dashboard or a website widget has no phone number to file it under.
  if (!pc || !customerNumber) return { kind: 'other', agentId, reason: 'not a phone call' };
  const analysis = (d.analysis ?? {}) as Record<string, unknown>;
  const collected: AgentCall['collected'] = {};
  const dcr = analysis.data_collection_results;
  if (dcr && typeof dcr === 'object' && !Array.isArray(dcr)) {
    for (const [key, item] of Object.entries(dcr as Record<string, unknown>).slice(0, 50)) {
      if (!/^[A-Za-z0-9_.-]{1,80}$/.test(key)) continue;
      const it = (item ?? {}) as { value?: unknown; rationale?: unknown };
      const v = it.value;
      const value = typeof v === 'string' ? v.slice(0, 2000) : typeof v === 'number' || typeof v === 'boolean' ? v : null;
      collected[key] = { value, rationale: str(it.rationale, 1000) };
    }
  }
  const transcript = (Array.isArray(d.transcript) ? (d.transcript as Record<string, unknown>[]) : [])
    .slice(0, 300)
    .map((t) => ({ role: str(t?.role, 20) ?? 'unknown', message: str(t?.message, 2000) ?? '', at: num(t?.time_in_call_secs) }))
    .filter((t) => t.message);
  return {
    kind: 'call',
    agentId,
    conversationId,
    direction: pc.direction === 'outbound' ? 'OUTBOUND' : 'INBOUND',
    outcome: RESULT[String(pc.call_result)] ?? 'UNKNOWN',
    customerNumber,
    agentNumber: str(pc.agent_number, 40),
    startedAt: when(meta.start_time_unix_secs, now),
    durationSeconds: Math.max(0, Math.min(86_400, Math.round(num(meta.call_duration_secs) ?? 0))),
    summary: str(analysis.transcript_summary, 4000),
    collected,
    transcript,
  };
}

/**
 * The structured record the agent is asked to collect (configure these data collection ids in the
 * ElevenLabs agent; see docs/integrations.md). Missing ids stay empty: nothing is guessed.
 */
export function structuredFields(c: AgentCall['collected']) {
  const text = (...keys: string[]) => {
    for (const k of keys) {
      const v = c[k]?.value;
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (typeof v === 'number') return String(v);
    }
    return null;
  };
  const flag = (...keys: string[]) =>
    keys.some((k) => {
      const v = c[k]?.value;
      return v === true || (typeof v === 'string' && /^(yes|true|y)$/i.test(v.trim()));
    });
  return {
    customerName: text('customer_name', 'name')?.slice(0, 120) ?? null,
    requirements: text('requirements', 'customer_requirements'),
    intent: text('intent', 'customer_intent')?.slice(0, 200) ?? null,
    followUpRecommendation: text('follow_up', 'follow_up_recommendation'),
    nextAction: text('next_action'),
    escalationRequested: flag('escalate', 'wants_human', 'escalation_requested'),
  };
}
