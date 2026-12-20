# ADR 0033: Lead touches as the only attribution record

Date: 20 Dec 2026. Status: accepted (Marketing M0).

## Context

A lead keeps its original source and campaign text, never changed, and repeat inquiries are timeline entries. Campaign reports (Milestone M1) need every inquiry that reached a lead, with its tracking (UTM tags, ad ids, page), so results can be counted by first touch, last touch or assisted. Webhooks are resent, Meta leads can be read late after an outage, and two inquiries for one person can arrive together.

## Decision

- **`lead_touches` is the attribution record.** One row per inquiry that reached a lead: kind (new lead, repeat inquiry, imported), time, source, source detail, lead source, campaign text, UTM source, medium, campaign, content and term, ad platform with external campaign, ad set, ad and form ids, landing page, and the timeline entry written with it. `campaign_id` stays null until campaigns exist (M1), when it becomes a foreign key. Leads get no campaign column; `leads.campaign` stays as it is.
- **Written in one place.** `enterLead`, the only way a lead is born or a repeat is logged, writes the touch in the same transaction. Ordinary messages, calls, notes and replies never call it.
- **Keyed by the event.** Each touch carries the id of what caused it, unique per organization: `intake/<lead intake id>` (website forms, partner systems, email alerts, Google, Meta, WhatsApp and voice agent leads), `manual/<new id>`, `csv_import/<import>:<row>`, `timeline/<activity id>` (backfill). A resent webhook is already stopped at the intake (its external id) and could not add a second touch anyway.
- **First touch.** Exactly one touch per lead is first (partial unique index): the earliest by time, ties going to the one written first. Writing a touch takes the lead row lock (`FOR NO KEY UPDATE`, which does not deadlock with the key-share lock that inserting the timeline entry holds) and moves the flag when the new touch is earlier. Meta leads are placed at Meta's `created_time` (not later than now), so a lead that waited out an outage keeps its place.
- **Backfill.** `pnpm --filter @reos/api backfill:touches -- --org <slug>` adds an `IMPORTED` touch for every CREATED and REPEAT_INQUIRY timeline entry without one, from the entry's own data, then settles first touches. It only adds rows, never changes leads or the timeline, can run again (it adds nothing the second time) and is audited.
- **Reading.** `GET /leads/{id}/touches` (`lead:read`, data scope) lists the lead's touches and those of leads merged into it, with the first and latest marked. It carries no contact details. The app role may change only `is_first`.

## Consequences

- The Analytics campaign table still groups the free-text field until M1's comparison shows the same counts.
- After an out-of-order Meta lead, the first touch can differ from `leads.source`; reports use touches, the lead keeps its original source.
- Merging leads keeps each lead's touches on that lead; reports that follow merges read both (M1).
