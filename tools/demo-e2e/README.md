# Demo end-to-end flows (Playwright)

Thirteen recorded flows that click through Real Estate OS as real people would, from setting up a
project to a customer signing in to the portal. Each flow opens a browser, shows a caption bar
that explains each step, saves a video, and logs anything that goes wrong (with a screenshot) to a
issue list. Use them to rehearse or re-record the demo, and as a smoke test after a change.

| # | Flow | Who signs in |
| --- | --- | --- |
| 1 | Organization, team, project, towers, unit import, price list (maker and checker), unit hold, audit | Owner, Sales Head |
| 2 | Assignment rule, website form on a landing page, CSV import of portal leads, walk-in, repeat inquiry | Org Admin |
| 3 | WhatsApp number, AI voice agent, Google Ads and Meta lead ads, each fed by a SAMPLE webhook; WhatsApp reply | Org Admin |
| 4 | Presales inquiry, duplicate and merge, first call, requirements, stage moves, AI qualification, pipeline | Presales, Sales Manager, Sales Executive |
| 5 | Site visit scheduled and completed, booking request, approval by a second person | Sales Executive, Sales Manager |
| 6 | Onboarding checklist, KYC upload and verification, payment plan and approval, payment and receipt, portal access | CRM, Sales Manager, Finance |
| 7 | Customer portal sign-in with an emailed code; booking, payments, receipts, documents | Customer |
| 8 | Analytics, Likely to book, AI assistant | Sales Head |
| 9 | Workflow builder: build, switch on, triggered by a new lead; audit log | Org Admin |
| 10 | Agreement sent, signing recorded and confirmed by a second person; the lead moves to Closed won | CRM, Sales Manager, Sales Head |
| 11 | Two-step sign-in chosen by the owner and turned on by Finance; masked contact details for Marketing; password reset | Owner, Finance, Marketing Manager, Sales Executive |
| 12 | No double booking, a rejected booking (unit released), a bounced payment rejected, a lead closed as lost | Sales Manager, Sales Head, CRM, Finance |
| 13 | Settings: new branch, member invitation, roles, onboarding checklist steps, audit log | Org Admin |

The flows build on each other (flow 5 books the lead flow 2 captured), so run them in order on a
fresh demo organization.

## What it needs

- The app running locally: API on :4000, web on :3000 (see the main README).
- Mailpit for email (`EMAIL_PROVIDER=smtp`, `SMTP_URL=smtp://localhost:1025`, inbox on :8025):
  invitations and the portal sign-in code are read from it.
- For flow 3 and the WhatsApp step of flow 9, in `apps/api/.env`:
  `WHATSAPP_PROVIDER=cloud`, `META_LEADS_PROVIDER=graph`, `VOICE_PROVIDER=elevenlabs`,
  `META_APP_SECRET` and `META_VERIFY_TOKEN` (any long demo values), `SECRETS_KEY`, and
  `META_GRAPH_URL=http://localhost:4100` so Meta lead reads and WhatsApp replies go to the sample
  server instead of Facebook.
- For the AI steps (flows 4 and 8): `LLM_PROVIDER=ollama` with a local model. Without it those steps
  show "not connected" and the flow carries on.
- `packages/db/.env` must hold only `MIGRATION_DATABASE_URL`: Prisma loads that file into the API's
  environment and its values win over `apps/api/.env`.

## Run it

```bash
cd tools/demo-e2e
npm install                       # Playwright, outside the pnpm workspace
npx playwright install chromium   # once

# 1. A fresh demo organization (from apps/api)
OWNER_PASSWORD='Skyline@Demo2026' npx ts-node -r tsconfig-paths/register src/cli/provision-organization.ts \
  --name "Skyline Developers" --slug skyline --owner-email owner@skyline.demo --owner-name "Sanjay Patel"

# 2. The SAMPLE event sender (keep it running; port 4100)
npm run sample-events

# 3. The team: company, branch, team and one member per role
OWNER_EMAIL=owner@skyline.demo OWNER_PASSWORD='Skyline@Demo2026' MEMBER_PASSWORD='Skyline@Demo2026' npm run seed-team

# 4. All flows, headless and quick
npm run demo
#    or watch them in a visible browser at presenting speed
npm run demo:watch
#    or only some flows
node run-all.js 5 6
```

Every login uses the password `Skyline@Demo2026` (set `DEMO_PASSWORD` to change it):
`owner@skyline.demo`, `neha.admin@`, `vikram.head@`, `anjali.manager@`, `rahul.sales@`,
`pooja.sales@`, `karan.presales@`, `meera.marketing@`, `suresh.crm@`, `divya.finance@` (all
`@skyline.demo`).

Output goes to `out/`: `videos/<flow>.webm` with `videos/<flow>.captions.json` (each caption and
when it appeared), `issues.jsonl` and `issues/*.png`, and `state.json` (values passed between flows).

To add a spoken voice-over to the videos, see [voiceover/README.md](voiceover/README.md):
`npm run voiceover:setup` once, then `npm run voiceover`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `BASE_URL` | `http://localhost:3000` | Web app |
| `API_URL` | `http://localhost:4000/api/v1` | API (used only for look-ups) |
| `SAMPLE_URL` | `http://localhost:4100` | SAMPLE event sender |
| `MAILPIT_URL` | `http://localhost:8025` | Mailpit |
| `HEADED` | off | `1` opens a visible browser |
| `CAPTION_LANG` | `en` | `hi` shows the captions in Hindi (from `voiceover/lines/hi/`); `captions.json` keeps the English caption for the voice-over |
| `OUT_DIR` | `out` | Where videos, captions and issues go |
| `SLOWMO` | `120` | Milliseconds between actions |
| `CAPTION_SCALE` | `1` | Multiplies how long each caption stays |
| `STEP_SHOTS` | off | Set to `1` to save a full-page screenshot at every caption in `out/steps/` |
| `OUT_DIR` | `./out` | Where videos and issues go |

## The SAMPLE event sender

`sample-events/server.mjs` stands in for services that need paid or live accounts. It is never
used in production and says so on every screen.

- `http://localhost:4100`: forms that send a WhatsApp message, a finished AI voice agent call, a
  Google Ads lead and a Meta lead ad to the app. Each one is the webhook the real service sends,
  in its documented shape and signed the same way, so the app's own checks run.
- It answers the app's calls to the Meta Graph API (reading a Meta lead, subscribing a Page,
  sending a WhatsApp reply). Replies are kept on its page, never delivered.
- `/demo-page`: a sample landing page that shows the website form snippet flow 2 copies from the app.

## Not covered yet

- Lead-alert emails from portals (needs an IMAP mailbox).
- Refunds and booking cancellation, site visit no-shows and reschedules, rejecting a price list,
  booking or payment.
- Custom roles, pipeline settings, deactivating a member.
