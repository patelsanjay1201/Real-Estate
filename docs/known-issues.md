# Known issues and open items

| Item | Impact | Plan |
| --- | --- | --- |
| No administrator reset for two-step sign-in | A person who loses both their phone and their recovery codes cannot sign in; MFA secrets are per person across organizations, so one organization's admin should not clear them | A platform operator clears `mfa_secret`, `mfa_enabled_at` and the person's `mfa_recovery_codes` (audited) after checking identity; add a platform CLI command |
| SMS and WhatsApp sign-in codes are not connected by default | They need a paid provider (Twilio, or a WhatsApp Business number with an approved authentication template); Indian SMS gateways (DLT-registered templates) have no adapter yet | Set `SMS_PROVIDER` and its credentials; add an adapter for an Indian gateway if chosen |
| Two-step sign-in needs SECRETS_KEY | Without it MFA cannot be set up and the role requirement is not enforced (a warning is logged); production refuses to start with `MFA_REQUIRED_ROLES` set and no key | Set SECRETS_KEY everywhere real people sign in |
| Access tokens are HS256 (shared secret) | Fine for one API; other services cannot verify tokens without the secret | Move to asymmetric keys (ES256 with `kid` rotation) when a second service verifies tokens |
| Email has only `log` and `smtp` adapters | Invitations are not delivered unless SMTP is configured | Matches the free-first plan; provider adapters added in Phase 2 |
| No browser end-to-end tests in CI | UI regressions can slip through | Add Playwright in Milestone 1.3, once lead flows exist |
| Hierarchy records cannot be deleted or archived | Typos need renaming instead | Add archive (soft delete) with checks for children and members |
| Rate limiting counts per IP and route only | Per-user and per-API-key limits from the design are not in place yet | Add with API keys in Phase 2 |
| `app.rls_bypass` session flag | Any code path that sets it skips RLS | Used only by organization provisioning and invitation acceptance (both audited), and inside the `intake_source_for_key` lookup function, which resets it before returning (ADR 0007); reviewed in every PR |
| Holds expire lazily | An expired hold is closed the next time anyone reads or acts on that unit or lists units, not at the exact expiry time; no one is notified | Add a BullMQ scheduled job (and a notification to the holder) with the workflow engine in Phase 2 |
| Price lists cannot be deleted | Abandoned drafts stay in the list | Add discard for DRAFT and REJECTED lists |
| Inventory grid loads all units of a project in the browser | Fine to a few thousand units; slow beyond that | Load per tower and add server-side counts when a project exceeds ~5,000 units |
| Price lists set one list price per unit | No price components yet (PLC, floor rise, parking, GST, stamp duty) | Add a cost-sheet model with the booking module (Phase 4); needs your rules per project |
| Branch and company scope need a branch on the member | A Sales Head, Marketing Manager, Finance or CRM user with no branch set sees only their own leads | Set each member's branch on the Members page. Safe default chosen on purpose: show less, never more |
| Task reminders are in-app only | Overdue tasks show in the sidebar badge, the overview and the Tasks page, but nobody gets an email or WhatsApp nudge, and managers are not alerted | Phase 2: scheduled reminder and escalation jobs (BullMQ) through the notification port |
| A task on a lead goes only to the lead's owner or to the person creating it | A manager cannot hand one lead task to a colleague without reassigning the lead | Safe default so nobody sees a customer outside their data scope. Revisit if you want shared lead work (for example a site-visit helper) |
| Tasks have no recurrence or bulk actions | Repeating to-dos must be added one by one | Add with the workflow engine |
| Duplicates are suggested, never merged automatically | Someone with `lead:merge` must look at the Possible duplicates card | By design (ADR 0010); revisit after seeing real data |
| Pipeline settings have an API but no screen yet | Renaming stages or changing allowed moves needs an API call | Add a settings screen with the workflow builder |
| Lead score is entered by hand | No predictive score yet | AI-suggested score (stored as AI_SUGGESTED) in Phase 3 |
| Lead capture runs synchronously | Fine for forms; a burst of thousands of leads at once would queue on the database | Accept-store-queue with BullMQ comes with the portal and ad webhooks (later in Phase 2) |
| A website form's key is visible in the page | Anyone can post leads to that one source | By design (publishable key, ADR 0007); limited by allowed websites, honeypot, rate limits and the optional Turnstile check; rotate the key to stop abuse |
| Response SLA defaults (30 minutes, 09:00 to 20:00 every day, escalate every 30 minutes, no automatic hand-over) | Defaults, not your rules | Change them on the Lead assignment page |
| The intake log keeps submissions indefinitely | Personal data in rejected and spam submissions is kept with no expiry | Add a retention period (for example 90 days for rejected and spam) with the data-retention work |
| Error replies to plain HTML forms are JSON | A visitor who submits a bad phone number without the script sees raw JSON | The script version shows a friendly message; an error page option can be added |
| CSV import runs in the request and is capped at 2,000 rows | A bigger file must be split; a 2,000-row import takes a few seconds | Move to a BullMQ job with progress when the queue arrives with the portal and ad webhooks |
| CSV reader does not support line breaks inside a quoted cell | A row whose remarks contain a line break is split and its pieces are rejected, which the check shows before anything is saved | Switch to a full CSV parser if real exports need it |
| Imported leads get no first-call task | Old leads land without a follow-up | Safe default (a big backlog would flood task lists); assignment rules and SLAs later in Phase 2 can add them |
| An import cannot be undone in one step | Wrongly imported leads must be closed one by one | Each lead carries its import id, so a bulk "close leads from this import" action can be added |
| Assignment rules cannot route by language | The design lists language-based routing | Add when leads record a preferred language |
| A sales head with no branch can only put themselves in a rule's pool | Same safe scope default as manual assignment | Set the sales head's branch on the Members page, or let an admin build the rule |
| Assignment rules apply only to leads that arrive without an owner | A lead source with its own owner, or manual entry, never uses the rules | By design (ADR 0008); clear a source's owner to let the rules decide |
| Working hours are the same every day | No weekly off days, half days or public holidays | Add a holiday calendar and per-weekday hours |
| SLA alerts reach email only when it is connected | Every escalation is also an in-app notice (bell and Notifications page, ADR 0031); with `EMAIL_PROVIDER=log` the email copy is marked Skipped, not sent | Set EMAIL_PROVIDER=smtp (free Brevo or Gmail SMTP) for the email copies |
| A notification email can be lost if the server stops while sending it | It is marked Failed and not resent; the in-app notice is kept. Other failures are retried 5 times (1, 5, 15, 15 minutes) | Deliberate: never double-send (ADR 0031) |
| The SLA sweep runs inside the API process | Fine for one or a few API instances | Split into a worker process when load needs it (same code, JOBS_ENABLED switch) |
| A merge cannot be undone in the app | A wrong merge needs a manual fix | The merged lead is kept intact, so an unmerge can be added if needed |
| Leads for two different projects cannot be merged | The same person with two interests keeps two leads, and two contacts if the numbers differ | Add a contact-only merge if that turns out to be common |
| Portal alert templates are not published | The labels were chosen from common layouts, not real alerts from each portal; a portal can change its template at any time | Alerts that cannot be read are logged as rejected with their text. Check the first real alerts from each portal and add label names if needed |
| An alert's From address can be forged | Allowed senders are a filter, not proof | The forwarding address itself is secret (160-bit key); rotate it if it leaks. DKIM checking can be added |
| One mailbox serves every organization | The platform operator holds its password; an outage stops alerts for all organizations until it is fixed | Status and last error are shown on the Lead sources page. Per-organization mailboxes or an inbound webhook (for example Cloudflare Email Routing) can be added as adapters |
| An email source's address is shown only once | Losing it means issuing a new key and updating the forwarding filter | Same rule as all lead source keys (ADR 0007) |
| Alerts with a phone number but no labelled name are rejected | Such leads must be entered by hand from the log | Safe default: no made-up names. Revisit after seeing real alerts |
| Google Ads campaign names are not shown | Leads from a Google lead form carry the campaign, ad group and form ids, not their names | Names need the Google Ads API (developer token); add with marketing analytics |
| Lead forms without a phone question are refused | An email-only Google lead is logged as rejected | Leads currently need a phone number; ask for the phone on the form |
| The Google webhook has not been tested against a live Google Ads account | Tested against Google's documented format only | Use "Send test data" in Google Ads once the app has a public https address |
| Meta lead ads have not been tested against Meta itself | Tested against a local stand-in built from Meta's documented formats; field names or error codes may differ in practice | Set up the Meta app, subscribe a Page and send a lead with Meta's Lead Ads Testing Tool before relying on it |
| Losing SECRETS_KEY makes saved Page tokens unreadable | Meta leads fail until each token is entered again | Keep SECRETS_KEY in the secret store and its backup; key rotation (re-encrypting with a new key) can be added |
| Page tokens expire if they are not long-lived, or when the person who made them loses access | Meta leads fail with error 190 until a new token is saved | Failed leads are listed on the source and can be retried after saving a new token; an alert to admins can be added with notifications |
| Meta campaign names are not shown | Leads carry the Meta form and ad ids only | Reading campaign names needs the ads_read permission; add with marketing analytics |
| WhatsApp has not been tested against WhatsApp itself | Tested against a local stand-in built from Meta's documented formats | Connect a test number in a Meta app once the app has a public https address, and send it a message |
| Replies only within 24 hours of the customer's last message | After that, or to someone who never wrote, nothing can be sent from the app | Approved templates (paid per message) come with follow-up workflows, when wanted |
| WhatsApp media is not downloaded | Images, documents and voice notes show as "[image] caption" | Download and store them once file storage (Phase 4) exists |
| A failed WhatsApp reply is not retried | The person sees "Not delivered" with WhatsApp's reason and can send again | Deliberate: never send twice |
| A WhatsApp reply counts as the first response for the SLA | A one-line reply stops the first-call clock | Safe default chosen; change if the first call must be a phone call |
| The voice agent has not been tested against ElevenLabs itself | Tested with a local signer that follows ElevenLabs' SDK; field names may differ in practice | Point a real agent's post-call webhook at the app once it has a public https address |
| Outbound AI calls cannot be started from the app | The agent can call out only if started in ElevenLabs | Needs a paid phone number in ElevenLabs and consent checks; add when wanted |
| Call records need fixed data collection ids in the agent | An agent set up without them gives a summary and transcript only | Setup steps are in docs/integrations.md |
| An escalation on an unowned lead creates no task | The "Asked for a person" flag shows on the call only | Give voice agent sources an owner, or use assignment rules |
| Call audio is not stored | Only the transcript is kept | Store it once file storage (Phase 4) exists |
| AI qualification has not been tried with a real local model | Tested against a stand-in that follows Ollama's documented API; a small model may often give answers that are set aside as invalid | Run `ollama pull llama3.2` (or a larger model) and try "Suggest" on real leads; switch models if many are invalid |
| The invented-price check looks for amounts written with ₹, Rs, INR, lakh or crore | An amount written another way (for example "120000" alone) is not caught | Accepting only applies qualification and score, never text, so a missed amount cannot reach the lead's verified fields |
| AI suggestions run only when a person asks | New leads are not scored automatically | Deliberate (ADR 0016); add automatic runs with follow-up workflows if wanted |
| Follow-up rules run only on incoming WhatsApp messages and answered voice agent calls | Leads that go quiet get no automatic reminder beyond their own follow-up dates and the response SLA | A scheduled "no contact for N days" sweep and a general workflow builder are Phase 5 (advanced workflow builder); site visit and booking workflows come with Phase 4 |
| A WhatsApp reply sent outside the app does not close the reply task | Replies sent from the WhatsApp Business app on the phone are not seen by the API | Mark the task done by hand; the Cloud API number cannot also be used in the phone app |
| Default follow-up times (60 working minutes to reply, 240 after an agent call) are a safe guess | Tasks may be due earlier or later than the sales team expects | Change them under Lead assignment; tell us the team's real targets |
| Customers get no automatic visit reminder | Only the host's task reminds anyone of a site visit | WhatsApp reminders outside the 24-hour window need paid approved templates; add with message templates, or send one by hand |
| Hosts can be double-booked | Two visits at the same time for one host are allowed (group visits are common) | Add a warning or a per-organization rule if the team wants one |
| An outcome can be recorded from 2 hours before a visit | Covers customers who come early; a safe guess | Change if the team wants a different window |
| The voice agent cannot book site visits yet | The design's `book_site_visit` agent tool is not built | Add with the agent tools in Phase 5, through the same visit service |
| Bookings have no approval limits | Any member with `booking:approve` can approve any discount | Add discount limits per role (the design's approval limits) once the owner sets the numbers |
| Finance is not notified of bookings | Finance has to check the Bookings page | Add with notifications in Phase 5, or the booking workflow events |
| An approver with company or branch scope but no branch sees only their own leads | They cannot approve bookings on other people's leads | Set the member's branch; this is the existing data-scope rule |
| Onboarding steps send no reminders | Overdue steps show only on the Onboarding page and the lead | Add step reminders with the notification centre or workflow builder (Phase 5) |
| Bookings approved before Milestone 4.3 have no checklist | Only affects local demo data | None needed in production; start one by hand if ever required |
| Virus scanning is off unless `MALWARE_SCAN_PROVIDER=clamav` | With the default `none`, uploads are stored and labelled "Not virus-scanned"; files uploaded before G-47 stay NOT_SCANNED | Run ClamAV (`docker compose --profile scan up -d`) and set the variable before production; add a job that rescans NOT_SCANNED files once a scanner is connected |
| No document retention policy | Files are kept forever, even archived ones | Decide retention with the owner (legal requirements differ by state) |
| Files are not moved when STORAGE_PROVIDER changes | Files saved in one store cannot be downloaded after switching to another | Copy files across with a one-off script when switching; the record says where each file is |
| Taxes and charges are not tracked | Payment plans cover the agreed price only; GST, stamp duty, registration and maintenance deposits are outside the app | Decide with the owner which charges to add and how they are approved |
| A confirmed payment cannot be reversed | A wrongly confirmed payment stays counted | Add a reversal with maker-checker approval if the finance team needs it |
| No PDF receipts or demand letters | The receipt number is shown in the app only | Add PDF receipts and demand letters (and sending them) with the customer portal or notifications |
| Finance members without a branch see only their own bookings | Finance has company scope, which needs a branch | Set the member's branch; this is the existing data-scope rule |
| Payment reminders are not sent | Overdue installments show only on the Payments page and the booking | Add reminders with notifications or the workflow builder (Phase 5) |
| Portal codes need real email | With `EMAIL_PROVIDER=log` the sign-in code only goes to the server log | Set `EMAIL_PROVIDER=smtp` (a free SMTP account works) before customers use the portal |
| Customers cannot upload KYC documents in the portal | They can raise requests and add files to them (ADR 0040), but those files do not join the reviewed documents | Add customer document uploads, reviewed by staff |
| Onboarding step names are written for staff | Customers see names like "Collect KYC documents" | Reword the steps under Onboarding, or add customer-facing names later |
| Portal access is per contact | A customer whose contact was merged keeps the access of the contact it was given to | Give access again on the surviving lead if needed |
| Analytics runs live queries | Large organizations may see a slow Analytics page | Add summary tables or a read replica when data grows |
| No ad spend in analytics | No cost per lead or return on ad spend | Add once the Google and Meta Ads connectors read spend |
| Reports cannot be saved, scheduled or exported | Managers copy numbers by hand | Add saved and emailed reports with the notification centre |
| The assistant was tested with a stand-in model, not real Llama | Small local models can call the wrong tool or word answers badly | Try it with `ollama pull llama3.2` (or qwen2.5:7b) on your Mac; every answer shows the data used and flags numbers not in it |
| Stored answers keep the data the assistant read | A member whose permissions are later reduced can still read their old answers | Add retention or redaction of old conversations if needed |
| Conversations cannot be deleted or renamed | The list grows | Add archiving later |
| Percentages and totals the model works out are flagged as not in the data | Correct sums are flagged too | Add computed rates to the tools if people ask for them often |
| Lead scoring has only demo history locally | The 120 past leads used to check the page are made-up local data, not in any migration or seed | Train on real history once the organization has 50 past leads and 5 bookings |
| The score uses only a lead's first week | Later activity (visits completed, negotiation) does not change the score | Add a second model for later stages if people ask for it |
| Retraining is manual | New patterns are picked up only when someone presses Train again | Add a monthly retrain job once the owner is happy with the model |
| AUC is noisy on small histories | With 50–100 past leads the held-back set is small | Treat the AUC as rough until there are a few hundred past leads |
| A booking after 90 days counts as not booked | Slow-closing projects look less likely | Make the 90-day horizon an organization setting if needed |
| The assistant drops arguments it does not know | Small models (llama3.2) add made-up arguments or send "null"; these are now left out and listed as "Ignored" instead of failing the call | A misspelt filter is ignored rather than refused, so a list can be wider than asked; the answer shows which arguments were ignored |
| Workflows have four triggers and three actions | No approvals, waiting for a reply, branches, stage moves or customer messages yet | Add them one at a time, each with the same safety review |
| Built-in automations are separate from workflows | The SLA and follow-up rules are still set on their own pages | Move them into workflows once the builder has the steps they need |
| Workflow due times are plain minutes | A task due "in 60 minutes" at 9 pm is due at 10 pm, not the next working morning | Add working-hours due times if people ask |
| A workflow email cut off mid-send is not tried again | If the server stops while sending, the step is marked failed so nobody gets it twice; the email may not have arrived | Press Try again on the run after checking with the recipient |
| Masking does not reach free text | A lead named "WhatsApp +91…" or "Caller +91…" (no name given), voice escalation task titles, call transcripts, AI summaries and notes can contain a number or email | Name such leads without the number, and mask phone-like text in these fields for members without `customer:pii:read` |
| A masked member can search by a full phone number | Marketing Manager can confirm that a number belongs to a lead (the result still shows it masked) | By design for de-duplication checks; restrict search to name for masked members if this matters |


## Marketing foundation (M0)

| Issue | Effect | Plan |
| --- | --- | --- |
| Only the Owner approves until limits are set | Safe default; suggested limits (Marketing Manager ₹50,000, Org Admin ₹5,00,000) are not set for you | Set them under Organization, Approval limits |
| Leads entered before M0 have no attribution history until the backfill runs | Their Attribution card is empty | Run `pnpm --filter @reos/api backfill:touches -- --org <slug>` once per organization; it is safe to run again |
| New booking, payment and support ticket events are recorded but not yet offered as workflow triggers | The workflow builder still lists four triggers | They feed campaign results in M1; builder support later (plan R9) |
| Notices have no per-member preferences, WhatsApp copy or digest | Everyone gets each notice in the app and by email | Add channels and preferences on the same outbox when needed |
| Company and branch scope need the member's branch set (plan R1) | Marketing members without a branch see too little in company-scoped lists | Set each marketing member's branch on the Members page |
| Scheduled campaigns are not started automatically | A campaign stays Scheduled after its start date until someone presses Start; leads still match it in the meantime | Add a daily job with the BullMQ scheduler (M2), with a notice to the owner |
| Campaign ad ids are typed in by hand | A mistyped id matches nothing (or the wrong campaign); fixing it does not move past leads | Read campaign and ad lists from the Google Ads and Meta Marketing APIs when those are connected (they need developer access and, for Google, a developer token); until then check the Attribution card on a test lead |
| Campaign company scope needs a company on the member | A Marketing Manager whose branch is not set sees only campaigns they own or created | Set the member's branch on the Members page (same safe default as leads) |
| Campaign results load the matching lead ids in memory | Fine to tens of thousands of leads per campaign; slower beyond that | Move to SQL aggregation or a nightly summary table if a campaign passes ~50,000 leads |
| Analytics campaign table still groups campaign text | Two spellings of one campaign show as two rows there | Switch it to campaign records in M2 once the comparison report on Campaign settings matches |

## Scheduled social posts (M2)

| Issue | Effect | Plan |
| --- | --- | --- |
| Not yet published to a real Facebook Page or Instagram account | Publishing is tested against a local stand-in for the Graph API that follows Meta's documented replies; Meta's real behaviour may differ in details | Set up the Meta app (docs/social-setup.md), connect a test Page and Instagram account, publish one post of each kind (single image, carousel, text) and record the result here |
| Instagram needs a public https address for images | Local development cannot publish to Instagram without a tunnel; with no `PUBLIC_API_URL` posts fail with a clear reason | Set `PUBLIC_API_URL` in production; use a tunnel for a local test |
| Images only | No video, reels, stories, first comments or post insights | Add them in a later milestone if the team asks |
| Festival dates are typed in each year | Nothing is suggested, so a missing festival gets no reminder | Safe default, because dates move each year; add a yearly reminder to fill in the calendar if needed |
| Meta app review | In development mode only people with a role on the Meta app can connect Pages | Fine for the organization's own Pages; app review and business verification are needed to offer this to other businesses |
| The calendar loads up to 200 posts per view | A month with more than 200 posts shows a Load more button rather than all of them at once | Raise the limit or add a per-day count endpoint if a team plans that many |
| Simulated posts are kept in Redis | They vanish after 30 days or when Redis is cleared; the posts in the planner stay, marked Simulated | Fine for testing; the simulator is not for production |
| The simulator cannot prove Meta accepts a post | It follows Meta's documented replies, but Meta may refuse something it accepts | Do the real-Page test with `SOCIAL_PROVIDER=graph` before relying on publishing |

## Hosted AI model (Claude)

| Issue | Effect | Plan |
| --- | --- | --- |
| Not yet tried with a real API key | Tested through the official SDK against a local stand-in that follows the documented replies; answer quality, speed and cost are not measured | Set a key (docs/ai-setup.md), try "Suggest" and the assistant on test leads, read the token counts in the API log and record the results here |
| One key and one model for the whole server | Every organization on the server shares the owner's AI bill; there is no monthly cap in the app, only 30 assistant questions per member per hour and the request limits | Set a spend limit in the Claude Console; per-organization usage records and caps before selling to several organizations |

## Campaign budgets (M3)

| Issue | Effect | Plan |
| --- | --- | --- |
| Spend is typed in by hand | Alerts are only as current as the last figure entered; days with nothing entered are listed as missing | Sync spend from the Meta Marketing and Google Ads APIs (next phase); synced rows replace each day the same way |
| Pausing and lowering budgets happen in this app only | A campaign paused here keeps running in Ads Manager until someone pauses it there; notices say so | In-app ads (later phase) send pauses and budget changes to the platform |
| Approval limits are in the organization's currency | A USD budget can only be approved by the Owner | Add limits per currency, or a dated exchange rate the organization enters |
| GST cannot be included | Budgets and spend are always before GST | Add the setting when a client needs it |
| No spend or remaining columns on the Campaigns list yet | Spend shows on each campaign's Budget card | Add a batched summary to the list endpoint |
| Budget thresholds are not yet workflow triggers | Companies cannot build their own automations on them | Add with the other marketing triggers (plan R9) |
| Changing an active campaign's type to Paid does not check its budget | An organic campaign switched to Paid while running keeps running without one | Check the budget on a type change too |

## Channel partners

| Issue | Effect | Plan |
| --- | --- | --- |
| Protection rules | Accepted by the owner as built (23 Dec 2026): 90 days, across all projects, still counts when the customer comes back directly; a customer with any open lead is never protected | None needed; the number of days is a setting on the Channel partners page |
| Commission rules | Accepted by the owner as built (23 Dec 2026): percentage of the agreed price (taken as before GST and stamp duty) or a fixed amount, drafted when the booking is confirmed, not tied to the customer's payments | None needed; change the code if the basis or due date changes |
| GST and TDS on commissions are not worked out | Finance must handle them outside the app | Add once the owner's accountant gives the rules |
| Commission approvals have no amount limit | Any approver other than the sender can approve any amount | Add an action to approval limits (ADR 0032) if wanted |
| A commission already paid on a cancelled booking is only flagged | Nothing records the money coming back | Add recovery entries when the owner decides how it is recovered |
| The portal tells a partner that a customer is already known | A partner can test phone numbers, up to 20 a minute | Watch the audit log; lower the limit if misused |
| No notice before a protection ends | Partners and staff see the days left only on screen | Add a daily job |
| No partner self sign-up, document upload, tiers, invoices or ranking | Staff add partners and keep papers elsewhere | Later, if wanted |

## Support tickets

| Issue | Effect | Plan |
| --- | --- | --- |
| Ticket rules are defaults, not confirmed | Categories, deadlines, the 7 days to reopen and who may handle tickets (ADR 0040) were chosen during the build | The owner confirms or changes them; deadlines and the person per category are settings on the Support page |
| Customers write only through the portal | A WhatsApp message or an email from a customer does not become a ticket; staff raise it from the lead | Add when an email or WhatsApp account is connected |
| Customers without portal access get no answer from the app | The ticket page warns staff to call them; no email is sent | Give portal access from the lead (needs a confirmed booking) |
| A ticket email that fails is not tried again | The reply is in the portal and the ticket does not show "customer emailed" | Move customer emails onto a retrying outbox |
| Working hours run every day | Deadlines count Sundays and holidays | Add weekly offs and a holiday list to the working-hours setting |
| Members without a branch see too little | A CRM executive with no branch sees only tickets of their own leads and those assigned to them | Set the member's branch; this is the existing data-scope rule |
| A refused message can leave its files in storage | Files are stored before the message is saved; if saving is then refused, the bytes stay with nothing pointing to them | Add a cleanup job for files no record points to |
| Files follow the storage and virus-scan settings | Without a scanner they are marked "Not virus-scanned"; without storage no files can be added | Same as customer documents: connect ClamAV before production |
| No satisfaction report, canned replies, knowledge base or AI drafts | Ratings show only on each ticket | Later, if wanted |
