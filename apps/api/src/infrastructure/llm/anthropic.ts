import Anthropic from '@anthropic-ai/sdk';
import { transformJSONSchema } from '@anthropic-ai/sdk/lib/transform-json-schema';
import { Logger } from '@nestjs/common';
import { type ChatMessage, type ChatOptions, type ChatReply, type Llm, LlmError, type ToolSpec } from './llm-port';

/** Room for the model's thinking and its answer; only tokens really used are billed. */
const MAX_TOKENS = 16_000;

export interface AnthropicOptions {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
}

/**
 * Anthropic's Claude API (ADR 0037): hosted and paid per token. What callers send leaves this server.
 * The key is read from the environment only, and no prompt, answer or key is logged.
 */
export class AnthropicLlm implements Llm {
  readonly configured = true;
  readonly provider = 'anthropic';
  readonly model: string;
  private readonly logger = new Logger('Anthropic');
  private readonly client: Anthropic;
  private readonly timeoutMs: number;

  constructor(o: AnthropicOptions) {
    this.model = o.model;
    this.timeoutMs = o.timeoutMs;
    // With an explicit key the SDK uses no other credential it might find on the machine.
    this.client = new Anthropic({ apiKey: o.apiKey, baseURL: o.baseUrl });
  }

  async json(system: string, user: string, schema: Record<string, unknown>): Promise<unknown> {
    const reply = await this.send({
      system,
      messages: [{ role: 'user', content: user }],
      output_config: {
        effort: 'medium',
        // Limits the API does not enforce (such as a maximum) move into descriptions; callers check them.
        format: { type: 'json_schema', schema: transformJSONSchema(schema) },
      },
    });
    if (reply.stop_reason !== 'end_turn') throw new LlmError(stopped(reply.stop_reason));
    const text = reply.content.findLast((b) => b.type === 'text')?.text;
    if (!text) throw new LlmError('The model returned no answer');
    try {
      return JSON.parse(text);
    } catch {
      throw new LlmError('The model did not return JSON');
    }
  }

  async chat(messages: ChatMessage[], tools: ToolSpec[], options: ChatOptions = {}): Promise<ChatReply> {
    const reply = await this.send({
      system: messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n\n'),
      messages: toAnthropic(messages),
      // The tools stay in every request of a conversation: earlier tool calls refer to them, and the
      // API ties the model's thinking to an unchanged tool list. tool_choice stops further calls.
      ...(tools.length
        ? {
            tools: tools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.parameters as Anthropic.Tool.InputSchema,
            })),
            tool_choice: { type: options.answerNow ? ('none' as const) : ('auto' as const) },
          }
        : {}),
      output_config: { effort: 'medium' },
      // Each round repeats the ones before it; cached input costs a fraction of the normal price.
      cache_control: { type: 'ephemeral' },
    });
    // Any other stop (cut off, refused) can leave half an answer or a half-written tool call.
    if (reply.stop_reason !== 'end_turn' && reply.stop_reason !== 'tool_use') throw new LlmError(stopped(reply.stop_reason));
    return {
      content: reply.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join(''),
      toolCalls:
        reply.stop_reason === 'tool_use'
          ? reply.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, arguments: b.input }))
          : [],
      raw: reply.content,
    };
  }

  private async send(body: Omit<Anthropic.MessageCreateParamsNonStreaming, 'model' | 'max_tokens'>): Promise<Anthropic.Message> {
    // One deadline for the whole call. The SDK retries rate limits and outages within it.
    const deadline = AbortSignal.timeout(this.timeoutMs);
    try {
      const reply = await this.client.messages.create(
        { model: this.model, max_tokens: MAX_TOKENS, ...body },
        { signal: deadline, timeout: this.timeoutMs },
      );
      const u = reply.usage;
      this.logger.log(
        `${reply.model}: ${u.input_tokens} input, ${u.cache_creation_input_tokens ?? 0} cache write, ${u.cache_read_input_tokens ?? 0} cache read, ${u.output_tokens} output tokens`,
      );
      return reply;
    } catch (e) {
      if (deadline.aborted) throw new LlmError('The model did not answer in time');
      if (!(e instanceof Anthropic.APIError)) throw e;
      // The reason goes to the server log for the admin; people see a plain sentence.
      this.logger.warn(
        `Request failed: status ${e.status ?? 'none'}, ${e.type ?? 'connection'}, request ${e.requestID ?? 'none'}: ${(e.apiMessage ?? '').slice(0, 200)}`,
      );
      throw new LlmError(failed(e, e.status as number | undefined, e.type));
    }
  }
}

function stopped(reason: Anthropic.Message['stop_reason']): string {
  if (reason === 'refusal') return 'The model declined to answer';
  if (reason === 'max_tokens') return 'The answer was too long and was cut off';
  return 'The model returned no usable answer';
}

function failed(e: Error, status: number | undefined, type: string | null): string {
  if (e instanceof Anthropic.APIConnectionTimeoutError) return 'The model did not answer in time';
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach the model';
  if (type === 'billing_error') return 'The AI service account has a billing problem. Ask your admin to check it';
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return 'The AI service did not accept the API key. Ask your admin to check it';
  if (e instanceof Anthropic.NotFoundError) return 'The AI service does not offer the configured model. Ask your admin to check it';
  if (e instanceof Anthropic.RateLimitError) return 'The AI service is at its limit. Try again in a few minutes';
  if (e instanceof Anthropic.InternalServerError) return 'The AI service is not available just now. Try again in a few minutes';
  return `The AI service refused the request${status ? ` (HTTP ${status})` : ''}. Ask your admin to check the server log`;
}

/**
 * The conversation as the Messages API takes it. A reply that asked for tools goes back exactly as it
 * came (its thinking is signed), and every call in it gets one result in the message that follows.
 */
function toAnthropic(messages: ChatMessage[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  let unanswered: string[] = [];
  let results: Anthropic.ToolResultBlockParam[] = [];
  const flush = () => {
    // Calls beyond the caller's limit were not run, and the API needs an answer to each.
    for (const id of unanswered)
      results.push({ type: 'tool_result', tool_use_id: id, is_error: true, content: 'Not run: too many tool calls at once.' });
    if (results.length) out.push({ role: 'user', content: results });
    unanswered = [];
    results = [];
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      if (!m.toolCallId) throw new Error('A tool result needs the id of its call');
      unanswered = unanswered.filter((id) => id !== m.toolCallId);
      results.push({ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content });
      continue;
    }
    flush();
    if (m.role === 'assistant' && m.raw) {
      const content = m.raw as Anthropic.ContentBlock[];
      unanswered = content.filter((b) => b.type === 'tool_use').map((b) => b.id);
      out.push({ role: 'assistant', content });
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  flush();
  return out;
}
