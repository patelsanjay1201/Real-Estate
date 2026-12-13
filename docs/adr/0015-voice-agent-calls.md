# 0015. AI voice agent call records (ElevenLabs Agents)

Status: accepted (Milestone 3.2)

## Context

The voice agent answers and places calls. ElevenLabs Agents handles the conversation and connects to a phone number through Exotel, Twilio or a SIP trunk, which is set up in ElevenLabs. When a call ends, ElevenLabs sends a post-call webhook (`post_call_transcription`) containing the transcript, `metadata.phone_call` (direction, external and agent numbers, call result) and the agent's `analysis`: a summary and `data_collection_results` (id, value, rationale). A failed outbound call sends `call_initiation_failure` instead. Webhooks are signed with a per-workspace secret: `ElevenLabs-Signature: t=<seconds>,v0=<hex HMAC-SHA256 of "<t>.<raw body>">`, with a 30-minute tolerance (taken from ElevenLabs' SDK, version 2.x). Each organization would use its own ElevenLabs workspace.

## Decision

- `VOICE_PROVIDER`: `none` (default, "not connected") or `elevenlabs`.
- An agent is a lead source of kind `VOICE_AGENT`. It stores the ElevenLabs agent id (unique across the platform) and the workspace's webhook secret, encrypted with `SECRETS_KEY` like the other tokens and never returned or audited.
- **Webhook** `POST /api/v1/ingest/voice/elevenlabs`:
  - The agent id in the body finds the source and its secret through a security-definer function.
  - The signature over the raw body is checked with that secret before anything is written.
  - An unknown agent, a wrong or old signature, or a missing secret all get the same 401.
  - Resent webhooks are stored once (unique conversation id per source).
- **Where a call goes:**
  - It goes to the person's open lead, found by phone and following merges.
  - An inbound caller without one becomes a new lead through `CaptureService.admit`. The name is the agent's `customer_name`, or "Caller +number". Consent is call back only.
  - An outbound call to a number that is not in the CRM is not recorded.
  - Test calls without a phone number are skipped.
- **The structured call record** (`calls` table, RLS):
  - It holds direction, outcome, duration, numbers, summary, requirements, intent, follow-up recommendation, next action, escalation, all data collection results and the transcript.
  - The AI-written fields are stored as `AI_SUGGESTED` and shown as "written by the AI, check before relying on it".
  - They are never copied into the lead's verified fields. Accepting suggestions comes with AI lead qualification.
  - The record is read from fixed data collection ids that the agent must be set up with: customer_name, requirements, intent, follow_up, next_action and wants_human. An id that is missing stays empty, so nothing is guessed.
- **Escalation:** when the caller asks for a person (`wants_human`), the lead's active owner gets an urgent call-back task due now. An unowned lead shows the flag on the call.
- **SLA:** an AI call is not a person responding, so it does not stop the first-call deadline.
- Lead page: a "Voice agent calls" card, plus an `AI_CALL` timeline entry.

## Consequences

- Receiving call records costs nothing beyond ElevenLabs and telephony. The free ElevenLabs tier includes a small number of agent minutes, and phone numbers are paid by the telephony provider.
- Starting outbound AI calls from the app is not built. It needs a paid phone number connected in ElevenLabs, and consent checks before each call.
- Tested against a local signer that follows the SDK's scheme, not against ElevenLabs itself (see known issues).
