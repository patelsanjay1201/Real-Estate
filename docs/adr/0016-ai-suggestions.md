# 0016. AI suggestions: lead qualification

Status: accepted (Milestone 3.3)

## Context

Sales teams want help judging which leads are promising. The project rules say that:
- AI works only through authorized application services.
- AI output stays a suggestion until a person accepts it.
- AI never invents prices, availability, payment status, legal facts or commitments.

The owner wants no paid API keys during the build.

## Decision

- **Language model port** `Llm`, chosen by `LLM_PROVIDER`:
  - `none` (default, "not connected")
  - `ollama`: a local model (free; set with `OLLAMA_URL`, `OLLAMA_MODEL`, `LLM_TIMEOUT_SECONDS`). The model's answer must follow a JSON schema (Ollama structured output) at temperature 0. Lead data never leaves the server.
  - Hosted providers send lead details outside the server, so they need the owner's decision. The owner approved a paid one as an option: see ADR 0037.
- **The tool is the service.** `POST /leads/:id/ai-suggestions/qualification` (permission `lead:update`, within the member's data scope) reads the lead through the same scope rules as the API.
  - The model sees: source, stage, project, unit type, bedrooms, budget (in rupees with the lakh or crore form), city, requirements, and the last 20 notes, calls, messages and AI call summaries.
  - It never sees the name, phone number or email.
  - The data is wrapped in `<lead>` tags, and the model is told never to follow instructions inside them.
- **Validation:** the answer is checked again in code: qualification from the allowed list, a whole-number score from 0 to 100, 1 to 5 short reasons, up to 5 missing items, and one next step.
  - Any money amount in the text that is not in the lead's own data counts as an invented price.
  - A failing answer is stored as INVALID with the reason and can never be applied.
  - A model that is down, or that answers with something other than JSON, stores nothing and returns `AI_UNAVAILABLE`.
- **Storage:** suggestions live in `ai_suggestions` (RLS, no DELETE grant).
  - At most one PENDING suggestion per lead and kind, enforced by a partial unique index under a lead row lock. A newer suggestion marks the older one SUPERSEDED.
  - Every suggestion is audited.
- **Accepting:** a person with `lead:update` accepts, which sets qualification and score in one transaction with an `UPDATED` timeline entry and an audit record. `scoreOrigin` stays `AI_SUGGESTED`, so reports can tell AI scores from human ones. Rejecting changes nothing.
- Suggestions are made only when a person asks: no automatic runs on every lead, which would cost model time with nobody reviewing.

## Consequences

- Free with a local model, but quality depends on the model. Small models may often be set aside as INVALID, which is the intended safe failure.
- Ollama needs a machine with enough memory (a 3B model needs about 4 GB).
- Further kinds of suggestion (requirement extraction, message drafts, property matches) reuse the same table, the same validation pattern and the same accept flow.
