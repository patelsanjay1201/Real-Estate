# ADR 0037: A hosted, pay-per-use language model (Claude)

Date: 23 Dec 2026. Status: accepted (the owner approved a pay-per-use option; the provider is the design package's default, to be confirmed by the owner).

## Context

AI suggestions (ADR 0016) and the assistant (ADR 0025) ran only on Ollama. That is free on a machine that is already there, but on a hosting service such as Render it needs its own large CPU-only server that is billed all month and answers slowly. The owner asked for a pay-per-use option, with Ollama kept as the free choice.

## Decision

- **A third adapter, `LLM_PROVIDER=anthropic`**, behind the same port. `none` stays the default and `ollama` is unchanged. Nothing is sent to Anthropic unless the server is configured for it.
- **Why Claude:** the design package names it as the default behind the language model port. The port stays provider-neutral, so another provider can be added the same way.
- **New dependency: `@anthropic-ai/sdk`**, the official client. It handles sign-in, retries and typed errors, which would otherwise be written by hand.
- **Configuration:** `ANTHROPIC_API_KEY` (required with this provider; the app refuses to start without it) and `ANTHROPIC_MODEL` (default `claude-opus-5-6`). The key lives only in the server's environment. It is never returned, logged or stored.
- **The same safeguards apply.** Answers go through the same validation, number checks, human acceptance, data scope and audit as with Ollama. Tools stay read-only.
- **Port changes for tool conversations.** Claude needs each tool result tied to its call and its own reply sent back unchanged. A tool call may carry an `id`, a reply may carry an opaque `raw` form, and the last round passes `answerNow` instead of dropping the tools. `raw` lives only for the length of one question.
- **Incomplete answers are discarded.** An answer cut off, declined or not matching the schema is a failure, never shown or stored as a suggestion.
- **Automatic fallback to another model on a refusal is not switched on.** Each stored answer names the model that wrote it, and some models, such as Haiku, do not support the fallback.
- **One time limit** (`LLM_TIMEOUT_SECONDS`) covers a call and its retries. Failures become plain sentences; the technical reason and the token counts go to the server log.

## Consequences

- **Lead data leaves the server.** Qualification sends the lead's details and recent conversation text, without the name, phone and email fields (free text that staff or customers typed can still contain them). The assistant also sends lead names, tasks, projects and report figures, never the phone and email fields. The Assistant page says so. Tell customers in the privacy notice.
- **Retention:** Claude Opus 5.6 requires Anthropic to keep prompts and answers for 30 days. Anthropic's documentation says retained data is not used for training without express permission.
- **Cost depends on use and on the model.** The app limits questions per member per hour but has no monthly cap; set a spend limit in the Claude Console.
- Not yet tried with a real key (see known issues).
