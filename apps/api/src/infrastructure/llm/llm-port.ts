/** A model call that failed or answered with something that is not JSON. Never contains the prompt. */
export class LlmError extends Error {}

/** A tool the model may ask to call (JSON schema parameters, as Ollama and OpenAI-style APIs take them). */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface ToolCall {
  /** The provider's id for the call, where it has one; its result must carry the same id. */
  id?: string;
  name: string;
  arguments: unknown;
}
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[]; raw?: unknown }
  | { role: 'tool'; toolName: string; toolCallId?: string; content: string };
export interface ChatReply {
  content: string;
  toolCalls: ToolCall[];
  /** The provider's own form of this reply. Pass it back unchanged on the assistant message; never store or read it. */
  raw?: unknown;
}
export interface ChatOptions {
  /** The model must answer from what it has; it cannot call the tools any more. */
  answerNow?: boolean;
}

/**
 * The language model port (ADR 0005, 0016). Callers send instructions and data, and a JSON schema the
 * answer must follow; they validate the answer again themselves, because a model can still return
 * anything. Adapters: none (not connected), ollama (local, free) and
 * anthropic (hosted, paid per use, ADR 0037).
 */
export interface Llm {
  readonly configured: boolean;
  readonly provider: string;
  readonly model: string;
  json(system: string, user: string, schema: Record<string, unknown>): Promise<unknown>;
  /** One turn of a conversation in which the model may answer or ask for tools. */
  chat(messages: ChatMessage[], tools: ToolSpec[], options?: ChatOptions): Promise<ChatReply>;
}
