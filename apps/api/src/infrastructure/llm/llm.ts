import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** A model call that failed or answered with something that is not JSON. Never contains the prompt. */
export class LlmError extends Error {}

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
}

class NoLlm implements Llm {
  readonly configured = false;
  readonly provider = 'none';
  readonly model = '';
  json(): Promise<unknown> {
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
    let res: Response;
    try {
      res = await fetch(`${this.url.replace(/\/+$/, '')}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          stream: false,
          format: schema,
          options: { temperature: 0 },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new LlmError(
        e instanceof Error && e.name === 'TimeoutError' ? 'The model did not answer in time' : 'Could not reach the model',
      );
    }
    const body = (await res.json().catch(() => null)) as { message?: { content?: unknown }; error?: unknown } | null;
    if (!res.ok)
      throw new LlmError(`The model refused: ${typeof body?.error === 'string' ? body.error.slice(0, 200) : `HTTP ${res.status}`}`);
    const content = body?.message?.content;
    if (typeof content !== 'string') throw new LlmError('The model returned no answer');
    try {
      return JSON.parse(content);
    } catch {
      throw new LlmError('The model did not return JSON');
    }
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
