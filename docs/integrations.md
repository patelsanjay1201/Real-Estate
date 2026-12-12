# Third-party integrations: free first, switchable by configuration

Rule: every external capability is a port (an interface in the API) with adapters. An environment variable picks the adapter. Credentials come from environment variables or a secret store, never from code. A capability with no adapter configured shows "Not connected" and never returns made-up data.

| Capability | Variable | Adapters now | Free default | Later |
| --- | --- | --- | --- | --- |
| Email | `EMAIL_PROVIDER` | `log`, `smtp` | `smtp` with Mailpit locally; a free SMTP account (Gmail, Brevo) in production | SES, SendGrid |
| LLM | `LLM_PROVIDER` | planned (Phase 3) | Ollama (local) | Gemini, Anthropic, OpenAI |
| File storage | `STORAGE_PROVIDER` | planned (Phase 4) | MinIO (S3-compatible) | AWS S3, Cloudflare R2 |
| WhatsApp | `WHATSAPP_PROVIDER` (`none`, `cloud`), with `META_APP_SECRET`, `META_VERIFY_TOKEN`; number id and token per source, in the app | `none` (shows "not connected"), `cloud` (built, Milestone 3.1: receive messages, reply within 24 hours) | Cloud API with a free Meta app: receiving and service replies are free up to the monthly allowance; templates (starting a conversation) are paid and not built yet | A BSP |
| Telephony | `TELEPHONY_PROVIDER` | planned (Phase 3) | `manual` call logging | Exotel, Twilio |
| Voice agent | `VOICE_PROVIDER` | planned (Phase 3) | disabled | ElevenLabs Agents or another provider |
| Lead sources: website forms and partner systems | per source, in the app | `POST /api/v1/ingest/leads` with a per-source key (built, Milestone 2.1) | Free: your own website or landing page posts to it | |
| Bot check on website forms | `CAPTCHA_PROVIDER` | `none`, `turnstile` | `none` (honeypot and rate limits); Cloudflare Turnstile is free | |
| Lead sources: portal lead-alert emails | `INBOUND_EMAIL_PROVIDER` (`none`, `imap`), `INBOUND_EMAIL_ADDRESS`, `IMAP_URL`, `IMAP_MAILBOX` | `none` (shows "not connected"), `imap` (built, Milestone 2.6) | A free Gmail or Zoho mailbox with an app password; each email source gets the address with +key, and portal alerts are forwarded to it | A portal API where your plan includes it; an inbound email webhook |
| Lead sources: Google Ads lead forms | per source, in the app | Webhook `POST /api/v1/ingest/google-lead-forms` with the source key as the form's webhook key (built, Milestone 2.7a) | Free on any Google Ads account; needs a public https address | Google Ads API for campaign names |
| Lead sources: Meta (Facebook and Instagram) lead ads | `META_LEADS_PROVIDER` (`none`, `graph`), `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_GRAPH_VERSION`; Page id and token per source, in the app | `none` (shows "not connected"), `graph` (built, Milestone 2.7b) | A free Meta app; webhook `/api/v1/ingest/meta-lead-ads`; Page tokens stored encrypted with `SECRETS_KEY` | |
| Lead sources: CSV | none | CSV import built (free, no account needed) | CSV import (also the way in for portal exports) | |

Costs and free allowances change. Check the providers' pricing pages before enabling a paid adapter. The design package lists the sources used in December 2026.
