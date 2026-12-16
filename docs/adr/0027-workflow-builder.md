# ADR 0027: Workflow builder

Date: 16 Dec 2026. Status: accepted (Milestone 5.4), defaults to be confirmed by the owner.

## Context

Managers want their own "when this happens, do that" rules (a task after a new lead from a portal, a note and an email to the owner when a visit goes well) without a developer. The design package (section 10) asks for versioned definitions, runs that never start twice for one event, waits that survive a restart, and retries. The existing automations (SLA, follow-up rules) are fixed code and stay as they are for now.

## Decision

- **Events.** Business services write a row to `domain_events` in the same transaction as the change (lead created, stage changed, lead assigned, site visit completed), so an event exists only if the change committed. Nothing is sent to an outside queue first.
- **Definitions.** A workflow has a trigger and up to 20 steps stored as JSON, checked by one validator for the API and on switch-on: conditions (lead source, project, stage, owner; the event's from and to stage; visit interest), waits up to 30 days, create task, add note, and email a team member or the lead's owner. Placeholders such as `{lead_name}` are filled from the lead. Every save that changes the steps makes a new version; a run keeps the version it started with.
- **Runs.** A BullMQ job every 10 seconds finds organizations with work (a security-definer function), matches new events to active workflows and creates runs. A run is unique per workflow and event in the database, so a replayed event never starts a second run. Due runs are locked with `FOR UPDATE SKIP LOCKED`, so two workers never run the same step.
- **Steps.** Conditions are checked against the lead as it is now. Tasks and notes run in one transaction with an audit record and a timeline entry. Waits store the time to resume, so a restart only delays them.
- **Retries.** A failed step is tried 3 times, after 1 and 5 minutes; then the run fails, is audited, and an admin can press Try again.
- **Email at most once.** An email step is marked as sending and leased for 10 minutes before it is sent outside the transaction. If the server stops mid-send, the step is marked failed rather than sent again, so nobody gets the same email twice.
- **Safety.** Workflows never change prices, units, bookings, payments or stages, and never message customers. Skips are recorded in plain words (merged lead, closed lead, no owner, inactive member). Pausing or archiving cancels waiting runs.
- **Permissions.** `workflow:manage` (owner and org admin) builds, switches on and pauses workflows and sees their runs. Tables have forced row-level security and only the grants the engine needs.

## Consequences

- Only four triggers and three actions at first; more (approvals, waiting for an event, branches, customer messages) need the same safety review.
- Due times are plain minutes, not working hours.
- The built-in SLA and follow-up automations are not yet expressed as workflows.
