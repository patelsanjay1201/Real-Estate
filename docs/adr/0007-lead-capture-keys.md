# ADR 0007: Lead capture through per-source keys

Status: accepted (Milestone 2.1)

## Context

Website forms, landing pages and partner systems need to send leads in without a user signing in. A form on a public web page cannot keep a secret, so whatever authenticates it is visible to anyone who opens the page. The capture endpoint must still respect tenant isolation, never create a second lead for a known buyer, keep attribution, and resist spam.

## Decision

1. **Each lead source has its own key** (`rk_` followed by 32 random characters, 192 bits). Only its SHA-256 hash is stored. The key appears once, in the create or rotate response. Rotating it stops the old key at once. The key is a publishable key: it can only add leads to its own source, with the source's fixed channel, project, campaign and owner. It cannot read anything.
2. **Finding the tenant from a key.** Capture requests carry no organization. `intake_sources` has FORCE row-level security like every tenant table. The only way the app role turns a key into an organization is the `intake_source_for_key(hash)` SECURITY DEFINER function. It matches one exact hash, returns just the organization and source ids, and resets the RLS bypass flag before returning. The rest of the capture then runs in a normal tenant transaction.
3. **The same entry rules as manual entry.** `enterLead` (`leads/lead-entry.ts`) is shared. A known phone number with an open lead for the same project becomes a repeat inquiry on that lead, so the original source and campaign stay. Captured leads and their timeline entries have origin `SYSTEM`, and audit records have actor type `SYSTEM`.
4. **Abuse controls:**
   - Optional allowed origins per web form source; the browser `Origin` header is checked.
   - A hidden honeypot field. Filled-in submissions are logged as spam but answered like any other.
   - `CAPTCHA_PROVIDER=turnstile` (Cloudflare Turnstile, free). It fails closed.
   - 30 requests per minute per IP address, and `INTAKE_RATE_PER_MINUTE` (default 60) per source, counted in Redis.
   - `external_id` makes resends idempotent.
   - The public answer is always "received" and never says whether the person was already known.
5. **Every submission is logged** in the append-only `lead_intakes` table (grants: SELECT and INSERT only) with its result. The API shows only the last four digits of the phone and the attribution. Names and full numbers stay on the lead, where data scope applies.
6. **CORS:** `/api/v1/ingest/*` answers any origin without credentials. All other routes stay limited to the web app's origin with cookies.

## Safe defaults chosen (to confirm)

- A captured lead whose source has an owner gets an automatic first-call task, due `INTAKE_FIRST_CALL_MINUTES` (default 30) after it arrives. Response SLAs and escalation come with assignment rules later in Phase 2.
- Submitting a form counts as consent to be called back. WhatsApp, SMS and email consent are recorded only when the visitor ticks the consent box.
- If the source's owner is no longer active, leads arrive unassigned and are visible to organization-wide roles.

## Consequences

- Anyone who copies a form's key can post leads to that source. Rate limits, allowed origins, the honeypot and Turnstile limit the damage, and rotating the key ends it.
- Capture runs synchronously: the lead exists when the 202 is returned. The design's accept-store-queue flow (BullMQ) arrives with the portal and ad webhooks, where providers need a fast acknowledgement.
