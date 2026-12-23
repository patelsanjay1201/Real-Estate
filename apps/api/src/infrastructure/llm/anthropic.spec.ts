import { ConfigService } from '@nestjs/config';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Env, validateEnv } from '../../config/env';
import { AnthropicLlm } from './anthropic';
import { type ChatMessage, LlmError, LlmFactory, type ToolSpec } from './llm';

const KEY = 'sk-ant-test-key-0123456789';
type Body = {
  model: string;
  system: string;
  tools?: { name: string; input_schema: unknown }[];
  tool_choice?: unknown;
  output_config: { effort: string; format?: { type: string; schema: Record<string, unknown> } };
  messages: { role: string; content: unknown }[];
};
type Reply = { status?: number; body?: unknown; hang?: boolean; headers?: Record<string, string> };

/** The Messages API's documented reply shape. */
const message = (content: unknown[], stop_reason = 'end_turn') => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-6',
  content,
  stop_reason,
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
});
const text = (t: string) => ({ type: 'text', text: t, citations: null });
const apiError = (status: number, type: string): Reply => ({
  status,
  // Errors the SDK would retry are marked not to be, so each case makes one request.
  headers: { 'x-should-retry': 'false' },
  body: { type: 'error', error: { type, message: 'secret detail from the service' }, request_id: 'req_1' },
});

describe('AnthropicLlm', () => {
  let server: Server;
  let url: string;
  let replies: Reply[] = [];
  let requests: { headers: Record<string, unknown>; url: string; body: Body }[] = [];
  const llm = (timeoutMs = 5000) => new AnthropicLlm({ apiKey: KEY, baseUrl: url, model: 'claude-opus-5-6', timeoutMs });

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += String(c)));
      req.on('end', () => {
        requests.push({ headers: req.headers, url: req.url!, body: JSON.parse(body) as Body });
        const r = replies.shift() ?? { body: message([text('ok')]) };
        if (r.hang) return;
        res.writeHead(r.status ?? 200, { 'content-type': 'application/json', ...r.headers });
        res.end(JSON.stringify(r.body));
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });
  beforeEach(() => {
    replies = [];
    requests = [];
  });

  const schema = {
    type: 'object',
    properties: { score: { type: 'integer', minimum: 0, maximum: 100 }, why: { type: 'array', items: { type: 'string' }, maxItems: 5 } },
    required: ['score', 'why'],
  };

  it('asks for JSON in the given schema, without limits the API rejects, and reads the answer', async () => {
    replies.push({ body: message([{ type: 'thinking', thinking: '', signature: 's' }, text('{"score":70,"why":["a"]}')]) });
    await expect(llm().json('rules', 'data', schema)).resolves.toEqual({ score: 70, why: ['a'] });
    const { headers, url: path, body } = requests[0];
    expect(path).toBe('/v1/messages');
    expect(headers.authorization).toBe(`Bearer ${KEY}`);
    expect(body).toMatchObject({ model: 'claude-opus-5-6', system: 'rules', messages: [{ role: 'user', content: 'data' }] });
    const sent = body.output_config.format!.schema as { additionalProperties: boolean; properties: Record<string, object> };
    expect(sent.additionalProperties).toBe(false);
    expect(sent.properties.score).not.toHaveProperty('maximum');
    expect(sent.properties.why).not.toHaveProperty('maxItems');
    // Rejected by current Claude models.
    expect(body).not.toHaveProperty('temperature');
  });

  it.each([
    ['refusal', 'The model declined to answer'],
    ['max_tokens', 'The answer was too long and was cut off'],
    ['schema_enforcement_failed', 'The model returned no usable answer'],
  ])('discards an answer that stopped with %s, even one that parses', async (stop, reason) => {
    replies.push({ body: message([text('{"score":70,"why":["a"]}')], stop) }, { body: message([text('half')], stop) });
    await expect(llm().json('r', 'd', schema)).rejects.toEqual(new LlmError(reason));
    await expect(llm().chat([{ role: 'user', content: 'q' }], [])).rejects.toEqual(new LlmError(reason));
  });

  it('rejects text that is not JSON, and an empty answer', async () => {
    replies.push({ body: message([text('Great lead!')]) }, { body: message([]) });
    await expect(llm().json('r', 'd', schema)).rejects.toEqual(new LlmError('The model did not return JSON'));
    await expect(llm().json('r', 'd', schema)).rejects.toEqual(new LlmError('The model returned no answer'));
  });

  describe('tools', () => {
    const tools: ToolSpec[] = [{ name: 'find_leads', description: 'Finds leads', parameters: { type: 'object', properties: {} } }];
    const asked = [
      { type: 'thinking', thinking: '', signature: 'signed' },
      { type: 'tool_use', id: 'toolu_1', name: 'find_leads', input: { owner: 'me' } },
      { type: 'tool_use', id: 'toolu_2', name: 'find_leads', input: {} },
    ];
    const start: ChatMessage[] = [
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'q' },
    ];

    it('returns the calls, then sends the reply back unchanged with one result for every call', async () => {
      replies.push({ body: message(asked, 'tool_use') });
      const r = await llm().chat(start, tools);
      expect(r.toolCalls).toEqual([
        { id: 'toolu_1', name: 'find_leads', arguments: { owner: 'me' } },
        { id: 'toolu_2', name: 'find_leads', arguments: {} },
      ]);
      expect(requests[0].body).toMatchObject({
        system: 'rules',
        tool_choice: { type: 'auto' },
        messages: [{ role: 'user', content: 'q' }],
      });

      // The caller ran only the first call; the second still needs an answer.
      await llm().chat(
        [
          ...start,
          { role: 'assistant', content: r.content, toolCalls: r.toolCalls.slice(0, 1), raw: r.raw },
          { role: 'tool', toolName: 'find_leads', toolCallId: 'toolu_1', content: '{"leads":1}' },
          { role: 'user', content: 'Answer now' },
        ],
        tools,
        { answerNow: true },
      );
      const { body } = requests[1];
      expect(body.messages).toEqual([
        { role: 'user', content: 'q' },
        { role: 'assistant', content: asked },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"leads":1}' },
            { type: 'tool_result', tool_use_id: 'toolu_2', is_error: true, content: expect.stringContaining('Not run') },
          ],
        },
        { role: 'user', content: 'Answer now' },
      ]);
      // Same tools as before, but no more calls.
      expect(body.tools).toEqual(requests[0].body.tools);
      expect(body.tool_choice).toEqual({ type: 'none' });
    });

    it('never returns a tool call from a reply that was cut off', async () => {
      replies.push({ body: message(asked, 'max_tokens') });
      await expect(llm().chat(start, tools)).rejects.toBeInstanceOf(LlmError);
    });
  });

  describe('failures', () => {
    it.each([
      [401, 'authentication_error', /did not accept the API key/],
      [403, 'permission_error', /did not accept the API key/],
      [402, 'billing_error', /billing problem/],
      [404, 'not_found_error', /does not offer the configured model/],
      [400, 'invalid_request_error', /refused the request \(HTTP 400\)/],
      [429, 'rate_limit_error', /at its limit/],
      [529, 'overloaded_error', /not available just now/],
    ])('explains HTTP %i (%s) without the key or the service’s own text', async (status, type, reason) => {
      replies.push(apiError(status, type));
      const e = await llm()
        .json('r', 'd', schema)
        .catch((x: Error) => x);
      expect(e).toBeInstanceOf(LlmError);
      expect((e as Error).message).toMatch(reason);
      expect((e as Error).message).not.toMatch(/sk-ant|secret detail/);
      expect(requests).toHaveLength(1);
    });

    it('tries again by itself when the service is briefly overloaded', async () => {
      replies.push({ ...apiError(529, 'overloaded_error'), headers: { 'retry-after-ms': '10' } }, { body: message([text('fine')]) });
      await expect(llm().chat([{ role: 'user', content: 'q' }], [])).resolves.toMatchObject({ content: 'fine', toolCalls: [] });
      expect(requests).toHaveLength(2);
    });

    it('gives up at the time limit, retries included', async () => {
      replies.push({ hang: true }, { hang: true }, { hang: true });
      const from = Date.now();
      await expect(llm(300).json('r', 'd', schema)).rejects.toEqual(new LlmError('The model did not answer in time'));
      expect(Date.now() - from).toBeLessThan(1500);
    });

    it('says so when the service cannot be reached', async () => {
      const down = new AnthropicLlm({ apiKey: KEY, baseUrl: 'http://127.0.0.1:1', model: 'claude-opus-5-6', timeoutMs: 10_000 });
      await expect(down.json('r', 'd', schema)).rejects.toEqual(new LlmError('Could not reach the model'));
    }, 15_000);
  });
});

describe('choosing the model by configuration', () => {
  const base = { APP_DATABASE_URL: 'postgresql://x', JWT_ACCESS_SECRET: 'x'.repeat(32) };
  const llmFor = (extra: Record<string, string>) => new LlmFactory(new ConfigService(validateEnv({ ...base, ...extra }))).llm;

  it('stays off by default, and Ollama still needs no key', () => {
    expect(llmFor({})).toMatchObject({ configured: false, provider: 'none' });
    expect(llmFor({ LLM_PROVIDER: 'ollama' })).toMatchObject({ configured: true, provider: 'ollama', model: 'llama3.2' });
  });

  it('uses Claude with a key, and another model when one is set', () => {
    expect(llmFor({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: KEY })).toMatchObject({
      configured: true,
      provider: 'anthropic',
      model: new Env().ANTHROPIC_MODEL,
    });
    const other = llmFor({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: KEY, ANTHROPIC_MODEL: 'claude-haiku-5-5' });
    expect(other.model).toBe('claude-haiku-5-5');
  });

  it('refuses to start without a key, and never prints a wrong one', () => {
    expect(() => llmFor({ LLM_PROVIDER: 'anthropic' })).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => llmFor({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'too-short' })).toThrow(/^(?!.*too-short)/);
  });
});
