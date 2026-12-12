# 0013. Meta (Facebook and Instagram) lead ads

Status: accepted (Milestone 2.7b)

## Context

Meta delivers lead ads through a webhook on the Page object (`leadgen` field). It sends only ids: page, form, ad and leadgen id. The lead's answers must then be read from the Graph API (`GET /{leadgen-id}`) with a Page access token that has `leads_retrieval`. Webhook calls are signed with the app secret (`X-Hub-Signature-256`, SHA-256 HMAC of the raw body). Meta retries failed deliveries for up to 36 hours and may send duplicates. Graph calls can fail for a while (outage) or for good (expired token, missing permission). The Meta app is free. Sandbox API access was not available while building this.

## Decision

- One Meta app per platform. Its secrets come from the environment: `META_LEADS_PROVIDER=graph`, `META_APP_SECRET`, `META_VERIFY_TOKEN`. The default `none` means "not connected".
- A new lead source kind, `META_LEAD_ADS`, stores the Facebook Page id, optional lead form ids, and the Page access token.
- The token is a credential an organization gives the app, so it is stored encrypted: AES-256-GCM with `SECRETS_KEY` from the environment. The ciphertext is bound to the organization and source id (additional authenticated data), so it cannot be copied to another row and used there. The API returns only whether a token is saved. Audit records show "(replaced)", never the token. Without `SECRETS_KEY`, tokens cannot be saved.
- **Accept, verify, store, queue.** The webhook checks the signature over the raw body, then finds the active Meta sources for the Page through a security-definer function. It stores one `meta_lead_events` row per source (unique per source and leadgen id, so resends are kept once), answers 200 at once, and queues a run.
- A BullMQ job (every minute, and right after each webhook) claims due events with `FOR UPDATE SKIP LOCKED` and a 5-minute lease. It reads each lead outside the transaction, then enters it through the same `CaptureService.admit` as every other source.
- **Failures:** an outage or network error is retried after 1, 2, 4 ... up to 60 minutes, for 8 attempts in all. A refused token, missing permission or unknown lead fails at once. Failed and skipped events are listed on the source, with Meta's message (tokens removed), and can be tried again after fixing the token.
- If two organizations connect the same Page, each reads the lead with its own token. Only a token Meta accepts gets the lead, so Meta's own permission check decides. Nothing reveals that another organization uses the Page.
- "Subscribe the Page" calls `POST /{page-id}/subscribed_apps?subscribed_fields=leadgen` with the saved token, so nobody needs the Graph API Explorer for that step.
- Fields: full_name (or first_name and last_name), phone_number, email, city. Other questions are kept as "Question: answer" on the lead. A lead without a name or phone is logged as rejected. Consent: call back only (ADR 0011).

## Consequences

- Free and official, with no scraping. It works once a Meta app is set up and the app is on a public https address.
- Tested against a local stand-in that follows Meta's documented request and response formats, not against Meta itself (see known issues).
- `SECRETS_KEY` must be kept and backed up. Losing it means every Page token must be entered again.
