# 0014. WhatsApp conversations (Cloud API)

Status: accepted (Milestone 3.1)

## Context

WhatsApp is where many buyers start. The WhatsApp Business Platform (Cloud API, hosted by Meta) is official and has no monthly fee. Customer messages and delivery updates arrive by webhook (object `whatsapp_business_account`, field `messages`), signed with the Meta app secret. A business may reply with free-form text for 24 hours after the customer's last message (the customer service window). Outside it, only pre-approved templates can be sent, and those are charged per message. Service replies inside the window are free up to a monthly allowance per number (1,000 per month when this was written; check Meta's pricing page). The same free Meta app used for lead ads (ADR 0013) can carry WhatsApp.

## Decision

- `WHATSAPP_PROVIDER`: `none` (default, "not connected") or `cloud`. `cloud` uses the Meta app's `META_APP_SECRET` and `META_VERIFY_TOKEN`, so they are required when either Meta provider is on.
- A number is a lead source of kind `WHATSAPP`: the Cloud API phone number id (unique across the platform: one number belongs to one organization), a display number, and an access token stored encrypted with `SECRETS_KEY`, like a Page token (never returned or audited). The source's channel, project, campaign and owner apply to the leads it creates.
- Webhook `GET/POST /api/v1/ingest/whatsapp`: verification challenge, then the `X-Hub-Signature-256` check over the raw body. The number is resolved through a security-definer function. Each step is idempotent (message ids are unique per number), so Meta's retries are safe; a failure part-way returns an error and Meta retries.
- **Incoming message:**
  - If the sender (phone in E.164, following contact merges) has an open lead, the message joins the most recently active one.
  - Otherwise it is a new inquiry, entered through `CaptureService.admit` like every other source. The name is the WhatsApp profile name, or "WhatsApp +<number>" when there is none (a clearly labelled placeholder, not an invented name). The first message becomes the requirements. Consent: call back only. Writing to the business lets it reply; it is not consent to marketing.
  - The message is stored in `messages` (tenant table with RLS) with a `MESSAGE_RECEIVED` timeline entry. Media is not downloaded yet: the type and caption are kept, like "[image] Like this layout".
- **Reply** `POST /leads/:id/messages` (permission `message:send`, within the member's data scope; otherwise 404):
  - Refused with a stable code when: WhatsApp is not connected, the contact is on Do not disturb, the person never wrote (`NO_CONVERSATION`), their last message is over 24 hours old (`WINDOW_CLOSED`), the number is switched off, or it has no token.
  - It goes out from the number the customer last wrote to.
  - The message is saved as SENDING with an audit record first, then sent, then marked SENT (accepted by WhatsApp) or FAILED with WhatsApp's reason. A crash between the steps leaves a visible SENDING message, never a silent loss. Nothing is retried automatically, so nothing is sent twice.
  - A sent reply adds a `MESSAGE_SENT` timeline entry and counts as the first response for the response SLA (ADR 0009).
- **Delivery updates** move forward only (SENT, DELIVERED, READ); a failure is accepted unless the message was already delivered. An update that arrives before the send call has saved the message id waits in Redis for 10 minutes and is applied when the id is saved.
- `GET /leads/:id/messages` (permission `lead:read`) returns the conversation for the person (their contact and any merged into it) and whether a reply is possible now, with the reason when not.

## Consequences

- Free to receive and to reply within the window. Starting a conversation (templates) is not built: it is the paid part, and needs template approval. It comes with follow-up workflows when the owner wants it.
- Tested against a local stand-in that follows Meta's documented formats, not against WhatsApp itself (see known issues).
- Media files are not stored until file storage (Phase 4) exists.
