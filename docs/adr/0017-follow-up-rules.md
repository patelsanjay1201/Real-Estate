# ADR 0017: Follow-up rules run in the event's transaction

Date: 2026-12-13. Status: accepted.

## Context

Phase 3 asks for follow-up workflows: when a customer writes on WhatsApp, or the AI voice agent finishes a call, someone must follow up. The project instructions describe a configurable workflow engine (triggers, conditions, actions, delays, approvals). That engine is planned as the Phase 5 advanced workflow builder. Phase 3 needs two dependable rules now, without building the engine early.

## Decision

- Two fixed rules, each with one organization setting in working minutes (0 switches it off):
  - **WhatsApp reply** (`followUpReplyMinutes`, default 60): a message on an existing open lead with an active owner creates a high-priority `WHATSAPP` task for the owner, due after the working minutes, never after the 24-hour reply window closes. A reply sent from the app completes it.
  - **After an agent call** (`followUpCallMinutes`, default 240): an answered voice agent call on an existing open lead with an active owner creates a `CALL` task for the owner. The agent's follow-up suggestion and next action go in the description, labelled as the agent's (AI output, not commitments). An escalation already creates an urgent call-back, so no second task is made.
- The rules run inside the transaction that stores the message or call (`modules/tasks/auto-follow-ups.ts`). The task exists exactly when the event does, and a resent webhook (already deduplicated) creates nothing.
- One open system task of each type per lead. The lead row is locked first, so two events at once cannot both create one; reopening a second is refused (`FOLLOW_UP_EXISTS`). The first deadline stands until the owner acts.
- A brand-new lead keeps only its first-call task from lead capture, so a new inquiry never gets two tasks.
- Tasks are `origin: SYSTEM`. Settings changes are audited with the organization update.

## Consequences

- No queue or scheduler is needed for these rules; they are as reliable as the webhook handling itself.
- Rules are not yet user-defined. When the Phase 5 workflow builder arrives, these two become its first built-in workflows, with the same settings.
- Time-based rules (a lead with no contact for N days) need a scheduled sweep and are deferred (known issues).
