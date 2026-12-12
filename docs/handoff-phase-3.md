# Phase 3 handoff (12 Dec 2026)

## Done
- 3.1 WhatsApp conversations: merged (PR 12), ADR 0014.

## In progress: 3.2 AI voice agent (branch `milestone-3.2-voice`, not yet a pull request)
- Built: lead source kind "AI voice agent" (ElevenLabs agent id, encrypted webhook secret), migration `20261212093000_voice_agent` (calls table with RLS, `intake_source_for_voice_agent`), signed post-call webhook `/ingest/voice/elevenlabs` (SDK scheme `t=,v0=` HMAC-SHA256, 30-minute tolerance), structured call records stored as AI_SUGGESTED, new callers become leads, "asked for a person" creates an urgent call-back task, `GET /leads/:id/calls`, `GET /voice/status`, web form, connect panel and "Voice agent calls" card on the lead page.
- Tests: 926 API tests and 45 unit tests pass locally (31 new API tests and 5 new unit tests for the voice agent). Web lint and typecheck pass.
- Left: web production build and a headless Chrome check, ADR 0015, docs (module checklist, integrations, known issues, .env.example `VOICE_PROVIDER`), then the pull request. Starting outbound AI calls is not built (needs a paid telephony number); record that in known issues.

## Not started (rest of Phase 3)
- 3.3 AI lead qualification: `LLM_PROVIDER` with Ollama as the free default; scores and qualification stored as AI_SUGGESTED until a person accepts.
- 3.4 Communication timeline: calls, WhatsApp messages and notes in one view.
- 3.5 Follow-up workflows: automatic follow-up tasks after messages and calls.
