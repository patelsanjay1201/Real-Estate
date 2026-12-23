import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AnthropicLlm } from './anthropic';
import { type ChatMessage, type ChatOptions, type ChatReply, type Llm, LlmError, type ToolSpec } from './llm-port';

export * from './llm-port';

class NoLlm implements Llm {
  readonly configured = false;
  readonly provider = 'none';
  readonly model = '';
  json(): Promise<unknown> {
    return Promise.reject(new LlmError('No language model is connected'));
  }
  chat(): Promise<ChatReply> {
    return Promise.reject(new LlmError('No language model is connected'));
  }
}

/** Ollama's chat API with structured output (format = JSON schema), temperature 0. */
class OllamaLlm implements Llm {
  readonly configured = true;
  readonly provider = 'ollama';

  constructor(
    private readonly url: string,
    readonly model: string,
    private readonly timeoutMs: number,
  ) {}

  async json(system: string, user: string, schema: Record<string, unknown>): Promise<unknown> {
    const message = await this.post({
      format: schema,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    });
    const content = message.content;
    if (typeof content !== 'string') throw new LlmError('The model returned no answer');
    try {
      return JSON.parse(content);
    } catch {
      throw new LlmError('The model did not return JSON');
    }
  }

  async chat(messages: ChatMessage[], tools: ToolSpec[], options: ChatOptions = {}): Promise<ChatReply> {
    const message = await this.post({
      tools: options.answerNow ? [] : tools.map((t) => ({ type: 'function', function: t })),
      messages: messages.map((m) =>
        m.role === 'tool'
          ? { role: 'tool', tool_name: m.toolName, content: m.content }
          : m.role === 'assistant' && m.toolCalls?.length
            ? {
                role: 'assistant',
                content: m.content,
                tool_calls: m.toolCalls.map(({ name, arguments: args }) => ({ function: { name, arguments: args } })),
              }
            : { role: m.role, content: m.content },
      ),
    });
    const calls = Array.isArray(message.tool_calls) ? (message.tool_calls as unknown[]) : [];
    return {
      content: typeof message.content === 'string' ? message.content : '',
      toolCalls: calls.map((c) => {
        const f = (c as { function?: { name?: unknown; arguments?: unknown } } | null)?.function;
        let args = f?.arguments;
        if (typeof args === 'string') {
          try {
            args = JSON.parse(args);
          } catch {
            /* left as text; the caller rejects it */
          }
        }
        return { name: typeof f?.name === 'string' ? f.name : '', arguments: args ?? {} };
      }),
    };
  }

  private async post(body: Record<string, unknown>): Promise<{ content?: unknown; tool_calls?: unknown }> {
    let res: Response;
    try {
      res = await fetch(`${this.url.replace(/\/+$/, '')}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: this.model, stream: false, options: { temperature: 0 }, ...body }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new LlmError(
        e instanceof Error && e.name === 'TimeoutError' ? 'The model did not answer in time' : 'Could not reach the model',
      );
    }
    const reply = (await res.json().catch(() => null)) as { message?: { content?: unknown; tool_calls?: unknown }; error?: unknown } | null;
    if (!res.ok)
      throw new LlmError(`The model refused: ${typeof reply?.error === 'string' ? reply.error.slice(0, 200) : `HTTP ${res.status}`}`);
    if (!reply?.message) throw new LlmError('The model returned no answer');
    return reply.message;
  }
}

@Injectable()
export class LlmFactory {
  readonly llm: Llm;
  constructor(config: ConfigService) {
    this.llm = connect(config);
  }
}

function connect(config: ConfigService): Llm {
  const timeoutMs = Number(config.get('LLM_TIMEOUT_SECONDS') ?? 60) * 1000;
  switch (config.get<string>('LLM_PROVIDER')) {
    case 'ollama':
      return new OllamaLlm(
        config.get<string>('OLLAMA_URL') ?? 'http://localhost:11434',
        config.get<string>('OLLAMA_MODEL') ?? 'llama3.2',
        timeoutMs,
      );
    case 'anthropic':
      return new AnthropicLlm({
        apiKey: config.getOrThrow<string>('ANTHROPIC_API_KEY'),
        baseUrl: config.getOrThrow<string>('ANTHROPIC_BASE_URL'),
        model: config.getOrThrow<string>('ANTHROPIC_MODEL'),
        timeoutMs,
      });
    default:
      return new NoLlm();
  }
}
