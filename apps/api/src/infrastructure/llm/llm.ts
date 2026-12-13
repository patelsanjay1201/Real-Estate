import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** A model call that failed or answered with something that is not JSON. Never contains the prompt. */
export class LlmError extends Error {}

/** A tool the model may ask to call (JSON schema parameters, as Ollama and OpenAI-style APIs take them). */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface ToolCall {
  name: string;
  arguments: unknown;
}
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolName: string; content: string };
export interface ChatReply {
  content: string;
  toolCalls: ToolCall[];
}

/**
 * The language model port (ADR 0005, 0016). Callers send instructions and data, and a JSON schema the
 * answer must follow; they validate the answer again themselves, because a model can still return
 * anything. Adapters: none (not connected) and ollama (local, free).
 */
export interface Llm {
  readonly configured: boolean;
  readonly provider: string;
  readonly model: string;
  json(system: string, user: string, schema: Record<string, unknown>): Promise<unknown>;
  /** One turn of a conversation in which the model may answer or ask for tools. */
  chat(messages: ChatMessage[], tools: ToolSpec[]): Promise<ChatReply>;
}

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

  async chat(messages: ChatMessage[], tools: ToolSpec[]): Promise<ChatReply> {
    const message = await this.post({
      tools: tools.map((t) => ({ type: 'function', function: t })),
      messages: messages.map((m) =>
        m.role === 'tool'
          ? { role: 'tool', tool_name: m.toolName, content: m.content }
          : m.role === 'assistant' && m.toolCalls?.length
            ? { role: 'assistant', content: m.content, tool_calls: m.toolCalls.map((c) => ({ function: c })) }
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
    this.llm =
      config.get<string>('LLM_PROVIDER') === 'ollama'
        ? new OllamaLlm(
            config.get<string>('OLLAMA_URL') ?? 'http://localhost:11434',
            config.get<string>('OLLAMA_MODEL') ?? 'llama3.2',
            Number(config.get('LLM_TIMEOUT_SECONDS') ?? 60) * 1000,
          )
        : new NoLlm();
  }
}
