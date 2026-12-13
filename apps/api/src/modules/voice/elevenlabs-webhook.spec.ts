import { createHmac } from 'node:crypto';
import { agentIdOf, elevenLabsSignatureValid, readAgentEvent, structuredFields } from './elevenlabs-webhook';

const now = new Date('2026-12-12T10:00:00Z');
const secret = 'wsec_0123456789abcdef';
const sign = (raw: string, t = Math.floor(now.getTime() / 1000)) =>
  `t=${t},v0=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;

describe('elevenLabsSignatureValid', () => {
  const raw = '{"type":"post_call_transcription"}';
  it('accepts the SDK scheme and rejects anything else', () => {
    expect(elevenLabsSignatureValid(Buffer.from(raw), sign(raw), secret, now.getTime())).toBe(true);
    expect(elevenLabsSignatureValid(Buffer.from(raw + ' '), sign(raw), secret, now.getTime())).toBe(false);
    expect(elevenLabsSignatureValid(Buffer.from(raw), sign(raw), 'other-secret-000000', now.getTime())).toBe(false);
    expect(elevenLabsSignatureValid(Buffer.from(raw), undefined, secret, now.getTime())).toBe(false);
    expect(elevenLabsSignatureValid(Buffer.from(raw), 'v0=abc', secret, now.getTime())).toBe(false);
  });
  it('rejects old signatures (replays)', () => {
    const old = Math.floor(now.getTime() / 1000) - 31 * 60;
    expect(elevenLabsSignatureValid(Buffer.from(raw), sign(raw, old), secret, now.getTime())).toBe(false);
  });
});

const call = (over: Record<string, unknown> = {}) => ({
  type: 'post_call_transcription',
  event_timestamp: 1765533600,
  data: {
    agent_id: 'agent_abc',
    conversation_id: 'conv_1',
    status: 'done',
    transcript: [
      { role: 'agent', message: 'Hello, Riverside Heights.', time_in_call_secs: 0 },
      { role: 'user', message: 'I want a 3BHK.', time_in_call_secs: 4 },
    ],
    metadata: {
      start_time_unix_secs: 1765533500,
      call_duration_secs: 95,
      phone_call: {
        type: 'exotel',
        direction: 'inbound',
        external_number: '+919820012345',
        agent_number: '+918000000000',
        call_sid: 'x',
        call_result: 'answered',
      },
    },
    analysis: {
      call_successful: 'success',
      transcript_summary: 'Wants a 3BHK.',
      data_collection_results: {
        customer_name: { data_collection_id: 'customer_name', value: 'Rohan Gupta', rationale: 'Said his name' },
        wants_human: { data_collection_id: 'wants_human', value: true, rationale: 'Asked for sales' },
      },
    },
    ...over,
  },
});

describe('readAgentEvent', () => {
  it('reads a phone call with its analysis', () => {
    const e = readAgentEvent(call(), now);
    expect(e).toMatchObject({
      kind: 'call',
      agentId: 'agent_abc',
      conversationId: 'conv_1',
      direction: 'INBOUND',
      outcome: 'ANSWERED',
      customerNumber: '+919820012345',
      durationSeconds: 95,
      summary: 'Wants a 3BHK.',
    });
    expect(e.kind === 'call' && e.transcript).toHaveLength(2);
    expect(e.kind === 'call' && structuredFields(e.collected)).toMatchObject({
      customerName: 'Rohan Gupta',
      escalationRequested: true,
      requirements: null,
    });
  });

  it('skips calls without a phone number and other event types', () => {
    expect(readAgentEvent(call({ metadata: { call_duration_secs: 3 } }), now)).toMatchObject({ kind: 'other', reason: 'not a phone call' });
    expect(readAgentEvent({ type: 'post_call_audio', data: { agent_id: 'a', conversation_id: 'c' } }, now).kind).toBe('other');
    expect(agentIdOf({ data: { agent_id: "'; drop" } })).toBeNull();
  });

  it('reads a failed outbound call', () => {
    const e = readAgentEvent(
      {
        type: 'call_initiation_failure',
        event_timestamp: 1765533600,
        data: {
          agent_id: 'agent_abc',
          conversation_id: 'conv_2',
          failure_reason: 'no-answer',
          metadata: { type: 'sip', body: { to_number: '+919820012345', from_number: '+918000000000' } },
        },
      },
      now,
    );
    expect(e).toMatchObject({ kind: 'failure', outcome: 'NO_ANSWER', customerNumber: '+919820012345' });
  });
});
