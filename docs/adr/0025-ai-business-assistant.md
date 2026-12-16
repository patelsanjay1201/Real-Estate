# ADR 0025: AI business assistant

Date: 16 Dec 2026. Status: accepted (Milestone 5.2), defaults to be confirmed by the owner.

## Context

Owners and staff want to ask plain questions ("which of my leads have a follow-up due?", "how many leads came from MagicBricks this week?") instead of building filters. The project rules say agents act only through typed backend tools with the same authorization, validation and audit as the REST API, never get database access, never invent prices, availability, payment status or commitments, and that AI output is marked as such. The owner wants free tools during the build.

## Decision

- **Model through the existing LLM port.** The port gained `chat(messages, tools)`; the Ollama adapter uses Ollama's tool calling (`tools`, `message.tool_calls`, `role: tool` results). With `LLM_PROVIDER=none` the page says "Not connected". The model needs tool support (llama3.1, llama3.2, qwen2.5).
- **Six read-only tools** wrap existing services: `find_leads`, `get_lead`, `list_tasks`, `list_projects`, `project_inventory`, `analytics_overview`. A tool is offered only when the member holds all its permissions, and checked again when called. Arguments are checked against the tool's parameters and the REST DTO (whitelist, forbid unknown). Services apply data scope and tenant isolation as usual; a record out of reach is reported as not found. Results go to the model with money in readable form and times in the organization's timezone, never phone numbers or emails, at most 20 rows and 12,000 characters each. There is no tool that changes anything.
- **Limits.** Up to 4 rounds of up to 4 tool calls, then the model must answer without tools. 30 questions per member per hour (`ASSISTANT_QUESTIONS_PER_HOUR`). The model call runs outside database transactions.
- **Honest answers.** The system prompt requires facts from tools only and treats tool results as data, not instructions. Every answer is stored and shown as AI-generated with the tool calls and results behind it. Numbers in the answer that appear in no tool result (or the question) are listed as "check before using". Failures are stored as failed answers, never filled in.
- **Privacy and records.** Conversations belong to the member who asked; nobody else, owners included, can open them through the API. Questions and answers are append-only for the application role. Each question writes an audit record with the tools and arguments used and the answer status, but not the answer text.
- **Permission** `assistant:use` for every staff role; what the assistant can read still depends on each member's other permissions.

## Consequences

- Answer quality depends on the local model; the data shown with each answer lets people check it.
- Stored answers keep what the member could read at the time.
- A hosted model (Gemini, Anthropic, OpenAI) can be added as another adapter later; it would send lead names and details off the server, so it needs the owner's decision.
