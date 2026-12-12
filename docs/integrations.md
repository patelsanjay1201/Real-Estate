# Third-party integrations: free first, switchable by configuration

Rule: every external capability is a port (an interface in the API) with adapters. An environment variable picks the adapter. Credentials come from environment variables or a secret store, never from code. A capability with no adapter configured shows "Not connected" and never returns made-up data.

| Capability | Variable | Adapters now | Free default | Later |
| --- | --- | --- | --- | --- |
| Email | `EMAIL_PROVIDER` | `log`, `smtp` | `smtp` with Mailpit locally; a free SMTP account (Gmail, Brevo) in production | SES, SendGrid |
| LLM | `LLM_PROVIDER` | planned (Phase 3) | Ollama (local) | Gemini, Anthropic, OpenAI |
| File storage | `STORAGE_PROVIDER` | planned (Phase 4) | MinIO (S3-compatible) | AWS S3, Cloudflare R2 |
| WhatsApp | `WHATSAPP_PROVIDER` | planned (Phase 3) | `console` until a number is verified, then the Cloud API | A BSP |
| Telephony | `TELEPHONY_PROVIDER` | planned (Phase 3) | `manual` call logging | Exotel, Twilio |
| Voice agent | `VOICE_PROVIDER` | planned (Phase 3) | disabled | ElevenLabs Agents or another provider |
| Lead sources: website forms and partner systems | per source, in the app | `POST /api/v1/ingest/leads` with a per-source key (built, Milestone 2.1) | Free: your own website or landing page posts to it | |
| Bot check on website forms | `CAPTCHA_PROVIDER` | `none`, `turnstile` | `none` (honeypot and rate limits); Cloudflare Turnstile is free | |
| Lead sources: CSV, portals, ads | per connection | CSV import built (free, no account needed); the rest planned later in Phase 2 | CSV import (also the way in for portal exports), portal lead-alert emails, Meta and Google lead webhooks | Portal APIs where your plan includes them |

Costs and free allowances change. Check the providers' pricing pages before enabling a paid adapter. The design package lists the sources used in December 2026.
