import './anthropic-env';
import { createServer, type Server } from 'node:http';
import { MAX_CALLS_PER_ROUND, MAX_ROUNDS } from '../src/modules/assistant/assistant.service';
import { createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';

type Block = { type: string; id?: string; tool_use_id?: string; content?: string; is_error?: boolean };
type Sent = {
  model: string;
  system: string;
  tools?: { name: string }[];
  tool_choice?: { type: string };
  output_config: { format?: unknown };
  messages: { role: string; content: string | Block[] }[];
};
type Reply = { status?: number; content?: unknown[]; stop?: string };

/** A stand-in for the Claude API's POST /v1/messages, in its documented shape. It replies with what the test queued. */
class FakeClaude {
  server!: Server;
  replies: Reply[] = [];
  requests: Sent[] = [];
  start() {
    this.server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += String(c)));
      req.on('end', () => {
        this.requests.push(JSON.parse(body) as Sent);
        const r = this.replies.shift() ?? { content: [{ type: 'text', text: 'Nothing to report.' }] };
        res.writeHead(r.status ?? 200, { 'content-type': 'application/json', 'x-should-retry': 'false' });
        res.end(
          JSON.stringify(
            r.status
              ? { type: 'error', error: { type: 'authentication_error', message: 'invalid key' } }
              : {
                  id: 'msg_1',
                  type: 'message',
                  role: 'assistant',
                  model: 'claude-opus-5-6',
                  content: r.content,
                  stop_reason: r.stop ?? 'end_turn',
                  stop_sequence: null,
                  usage: { input_tokens: 1, output_tokens: 1 },
                },
          ),
        );
      });
    });
    return new Promise<void>((ok) => this.server.listen(47817, '127.0.0.1', ok));
  }
  stop() {
    return new Promise<void>((ok) => {
      this.server.close(() => ok());
      this.server.closeAllConnections();
    });
  }
}

describe('hosted model (Claude)', () => {
  let t: TestApp;
  const claude = new FakeClaude();
  let org: Awaited<ReturnType<typeof newOrg>>;
  let leadId: string;
  let seq = 0;

  const thinking = { type: 'thinking', thinking: '', signature: 'signed' };
  const use = (n: number, input: unknown = { owner: 'me' }) =>
    Array.from({ length: n }, () => ({ type: 'tool_use', id: `toolu_${++seq}`, name: 'find_leads', input }));
  const ask = (question: string) => t.http().post(`${api}/assistant/conversations`).auth(org.token, bearer).send({ question }).expect(201);
  const suggest = () => t.http().post(`${api}/leads/${leadId}/ai-suggestions/qualification`).auth(org.token, bearer);

  beforeAll(async () => {
    await claude.start();
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'claude');
    const r = await t
      .http()
      .post(`${api}/leads`)
      .auth(org.token, bearer)
      .send({
        source: 'WEBSITE',
        contact: { fullName: 'Meera Shah', phone: '+919820044444', email: 'meera.private@example.com' },
        requirements: 'Wants a 2BHK near the metro',
        budgetMaxMinor: '450000000',
      })
      .expect(201);
    leadId = r.body.data.id;
  });
  afterAll(async () => {
    await t.close();
    await claude.stop();
  });
  beforeEach(async () => {
    claude.replies = [];
    claude.requests = [];
    await resetRateLimits();
  });

  it('reports the hosted model on both status endpoints, and never the key', async () => {
    for (const path of ['/ai/status', '/assistant/status']) {
      const r = await t.http().get(`${api}${path}`).auth(org.token, bearer).expect(200);
      expect(r.body.data).toMatchObject({ connected: true, provider: 'anthropic', model: 'claude-opus-5-6' });
      expect(JSON.stringify(r.body)).not.toContain('sk-ant');
    }
  });

  it('qualifies a lead without sending the name, phone or email', async () => {
    const good = {
      qualification: 'QUALIFIED',
      score: 78,
      reasons: ['Wants a 2BHK'],
      missingInfo: ['When they plan to buy'],
      nextStep: 'Offer a site visit',
    };
    claude.replies.push({ content: [thinking, { type: 'text', text: JSON.stringify(good) }] });
    const r = await suggest().expect(201);
    expect(r.body.data).toMatchObject({ status: 'PENDING', suggestion: good, model: 'anthropic/claude-opus-5-6' });
    const sent = JSON.stringify(claude.requests[0]);
    expect(sent).toContain('Wants a 2BHK near the metro');
    expect(sent).not.toMatch(/Meera|9820044444|private@example/);
  });

  it('still checks the answer: a score out of range is set aside', async () => {
    const bad = { qualification: 'QUALIFIED', score: 140, reasons: ['x'], missingInfo: [], nextStep: 'Call' };
    claude.replies.push({ content: [{ type: 'text', text: JSON.stringify(bad) }] });
    expect((await suggest().expect(201)).body.data).toMatchObject({ status: 'INVALID', suggestion: null });
  });

  it('answers through the tools, replaying the reply with a result for every call', async () => {
    const first = [thinking, ...use(MAX_CALLS_PER_ROUND + 1)];
    claude.replies.push({ content: first, stop: 'tool_use' }, { content: [{ type: 'text', text: 'You have 1 open lead: Meera Shah.' }] });
    const r = await ask('Which leads do I have?');
    const answer = r.body.data.messages[1];
    expect(answer).toMatchObject({ status: 'ANSWERED', content: 'You have 1 open lead: Meera Shah.', model: 'anthropic/claude-opus-5-6' });
    expect(answer.toolCalls).toHaveLength(MAX_CALLS_PER_ROUND);
    // The model's private reply is only passed back to it, never stored or shown.
    expect(JSON.stringify(r.body)).not.toContain('signed');

    const [, assistant, results] = claude.requests[1].messages;
    expect(assistant).toEqual({ role: 'assistant', content: first });
    const blocks = results.content as Block[];
    expect(blocks.map((b) => b.tool_use_id)).toEqual((first.slice(1) as Block[]).map((b) => b.id));
    expect(blocks.map((b) => !!b.is_error)).toEqual([false, false, false, false, true]);
    expect(blocks[0].content).toContain('Meera Shah');
    expect(blocks[0].content).not.toMatch(/9820044444|private@example/);
  });

  it('makes the model answer after the last round, keeping the same tools and earlier messages', async () => {
    for (let i = 0; i < MAX_ROUNDS; i++) claude.replies.push({ content: use(1), stop: 'tool_use' });
    claude.replies.push({ content: [{ type: 'text', text: 'Meera Shah is your open lead.' }] });
    const r = await ask('Keep looking');
    expect(r.body.data.messages[1].status).toBe('ANSWERED');
    expect(claude.requests).toHaveLength(MAX_ROUNDS + 1);
    expect(claude.requests.map((q) => q.tool_choice!.type)).toEqual([...Array<string>(MAX_ROUNDS).fill('auto'), 'none']);
    claude.requests.slice(1).forEach((q, i) => {
      const before = claude.requests[i];
      expect(q.tools).toEqual(before.tools);
      expect(q.system).toBe(before.system);
      expect(q.messages.slice(0, before.messages.length)).toEqual(before.messages);
    });
  });

  it('a refused key stores no suggestion, and the assistant points to the admin', async () => {
    claude.replies.push({ status: 401 }, { status: 401 });
    const before = await ownerTx(t, (tx) => tx.aiSuggestion.count({ where: { leadId } }));
    const r = await suggest().expect(422);
    expect(r.body).toMatchObject({ code: 'AI_UNAVAILABLE', detail: expect.stringContaining('did not accept the API key') });
    expect(await ownerTx(t, (tx) => tx.aiSuggestion.count({ where: { leadId } }))).toBe(before);
    const a = (await ask('Any leads?')).body.data.messages[1];
    expect(a).toMatchObject({ status: 'FAILED', content: expect.stringContaining('ask your admin') });
  });
});
