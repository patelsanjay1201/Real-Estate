# Third-party integrations: free first, switchable by configuration

Rule: every external capability is a port (an interface in the API) with adapters. An environment variable picks the adapter. Credentials come from environment variables or a secret store, never from code. A capability with no adapter configured shows "Not connected" and never returns made-up data.

| Capability | Variable | Adapters now | Free default | Later |
| --- | --- | --- | --- | --- |
| Email | `EMAIL_PROVIDER` | `log`, `smtp` | `smtp` with Mailpit locally; a free SMTP account (Gmail, Brevo) in production | SES, SendGrid |
| LLM | `LLM_PROVIDER` (`none`, `ollama`, `anthropic`), `OLLAMA_URL`, `OLLAMA_MODEL`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `LLM_TIMEOUT_SECONDS` | `none` (shows nothing), `ollama` (built, Milestone 3.3: lead qualification suggestions; Milestone 5.2: the assistant, using Ollama tool calling), `anthropic` (built, ADR 0037: the hosted Claude API, paid per use; sends lead details to Anthropic; not yet tried with a real key). Setup: `docs/ai-setup.md` | Ollama on your own machine or server (free; for example `ollama pull llama3.2`) | Gemini, OpenAI (they would send lead details off the server) |
| File storage | `STORAGE_PROVIDER` | built (4.4): `none`, `local`, `s3` | a local folder | AWS S3, Cloudflare R2 or any self-hosted S3-compatible server (same `s3` adapter) |
| Sign-in codes by SMS or WhatsApp | `SMS_PROVIDER` (`none`, `log`, `twilio`, `whatsapp`), `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`, `WHATSAPP_OTP_PHONE_NUMBER_ID`, `WHATSAPP_OTP_ACCESS_TOKEN`, `WHATSAPP_OTP_TEMPLATE`, `WHATSAPP_OTP_LANGUAGE` | built (ADR 0030): `none` ("Not connected"), `log` (development only, delivers nothing), `twilio` (SMS), `whatsapp` (authentication template) | none: email codes and authenticator apps are free; SMS and WhatsApp are paid per message | MSG91 or another Indian SMS gateway (same port) |
| Virus scan of uploads | `MALWARE_SCAN_PROVIDER` (`none`, `clamav`), `CLAMAV_URL`, `CLAMAV_TIMEOUT_SECONDS` | built (G-47): `none` (files stored and labelled "Not virus-scanned"), `clamav` (every upload streamed to clamd before it is stored; infected files refused; scanner down refuses uploads) | ClamAV, self-hosted and free (`docker compose --profile scan up -d`) | A cloud scanning API |
| WhatsApp | `WHATSAPP_PROVIDER` (`none`, `cloud`), with `META_APP_SECRET`, `META_VERIFY_TOKEN`; number id and token per source, in the app | `none` (shows "not connected"), `cloud` (built, Milestone 3.1: receive messages, reply within 24 hours) | Cloud API with a free Meta app: receiving and service replies are free up to the monthly allowance; templates (starting a conversation) are paid and not built yet | A BSP |
| Telephony | `TELEPHONY_PROVIDER` | planned (Phase 3) | `manual` call logging | Exotel, Twilio |
| Voice agent | `VOICE_PROVIDER` (`none`, `elevenlabs`); agent id and webhook secret per source, in the app | `none` (shows "not connected"), `elevenlabs` (built, Milestone 3.2: post-call webhooks become call records) | Off by default. ElevenLabs' free tier has a few agent minutes; the phone number (Exotel, Twilio or SIP) is set up in ElevenLabs | Starting outbound AI calls from the app |
| Lead sources: website forms and partner systems | per source, in the app | `POST /api/v1/ingest/leads` with a per-source key (built, Milestone 2.1) | Free: your own website or landing page posts to it | |
| Bot check on website forms | `CAPTCHA_PROVIDER` | `none`, `turnstile` | `none` (honeypot and rate limits); Cloudflare Turnstile is free | |
| Lead sources: portal lead-alert emails | `INBOUND_EMAIL_PROVIDER` (`none`, `imap`), `INBOUND_EMAIL_ADDRESS`, `IMAP_URL`, `IMAP_MAILBOX` | `none` (shows "not connected"), `imap` (built, Milestone 2.6) | A free Gmail or Zoho mailbox with an app password; each email source gets the address with +key, and portal alerts are forwarded to it | A portal API where your plan includes it; an inbound email webhook |
| Lead sources: Google Ads lead forms | per source, in the app | Webhook `POST /api/v1/ingest/google-lead-forms` with the source key as the form's webhook key (built, Milestone 2.7a) | Free on any Google Ads account; needs a public https address | Google Ads API for campaign names |
| Lead sources: Meta (Facebook and Instagram) lead ads | `META_LEADS_PROVIDER` (`none`, `graph`), `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_GRAPH_VERSION`; Page id and token per source, in the app | `none` (shows "not connected"), `graph` (built, Milestone 2.7b) | A free Meta app; webhook `/api/v1/ingest/meta-lead-ads`; Page tokens stored encrypted with `SECRETS_KEY` | |
| Ad campaign ids (Meta, Google) | none | Typed in by hand on each campaign (built, M1, ADR 0034): campaign, ad set or ad group, ad and lead form ids; leads from Meta and Google lead forms and UTM-tagged pages match them | Free, no API access needed | Google Ads API and Meta Marketing API to list campaigns and import spend (M2 onward; need developer access) |
| Scheduled Facebook and Instagram posts | `SOCIAL_PROVIDER` (`none`, `graph`, `simulator`), `META_APP_ID`, `META_APP_SECRET`, `PUBLIC_API_URL`, `MEDIA_MAX_MB`; accounts connected in the app | `none` (shows "Not connected"; posts can still be prepared and approved), `graph` (built, M2, ADR 0035: Facebook Login, Page and Instagram publishing, token checks), `simulator` (built, ADR 0038: test accounts and posts marked Simulated, nothing sent to Meta; not in production) | A free Meta app; Graph API publishing is free; images served from the API through signed links, so `PUBLIC_API_URL` must be public https. Setup: `docs/social-setup.md` | Reels, stories and video; post insights |
| Lead sources: CSV | none | CSV import built (free, no account needed) | CSV import (also the way in for portal exports) | |

Notification emails (SLA alerts and, from the marketing module on, approvals and alerts) go through the notification outbox (ADR 0031): five tries with growing waits, never sent twice. With `EMAIL_PROVIDER=log` each one is recorded as Skipped ("Email is not connected"), not Sent, and the notice still shows in the app.

Costs and free allowances change. Check the providers' pricing pages before enabling a paid adapter. The design package lists the sources used in December 2026.

## Setting up the voice agent (ElevenLabs Agents)

1. Create the agent in ElevenLabs and attach your phone number (Exotel, Twilio or SIP trunk) there.
2. In the agent's Analysis settings, add these data collection items. They fill the call record; any that are missing stay empty:
   - `customer_name` (string)
   - `requirements` (string)
   - `intent` (string)
   - `follow_up` (string)
   - `next_action` (string)
   - `wants_human` (boolean)
3. Create a post-call transcription webhook pointing to `https://<your app>/api/v1/ingest/voice/elevenlabs`. Optionally enable call initiation failure webhooks too.
4. Create an "AI voice agent" lead source with the agent id and the webhook secret. Set `VOICE_PROVIDER=elevenlabs` on the server.
