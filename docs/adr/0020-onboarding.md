# ADR 0020: Onboarding checklists start with the confirmed booking

Date: 2026-12-13. Status: accepted (defaults to be confirmed by the owner).

## Context

After a booking is approved, the CRM team collects documents, gets forms signed, shares the payment plan and moves towards the agreement. Each developer runs this a little differently, and nothing today tracks it.

## Decision

- Three tenant-owned tables with FORCE RLS: `onboarding_step_templates` (the organization's steps), `onboarding_checklists` (one per booking, unique on the booking) and `onboarding_steps`.
- **Copied, not linked.** When a booking is approved, the organization's steps are copied into a new checklist in the same transaction, with each due date counted from the approval. Changing the steps later affects only bookings approved afterwards.
- **Default steps** the first time an organization needs them: welcome call (1 day), KYC documents (3), photographs (3), booking form signed (3), payment plan shared (2), home loan details (optional, 14), agreement for sale shared (30). Admins change them on the Onboarding page (`onboarding:configure`).
- **Steps** are marked done (with an optional note), skipped with a reason (optional steps only), or reopened with a reason. The database refuses a skipped required step and a finished step without who and when.
- **Completion**: the checklist is complete when every required step is done; reopening a required step puts it back in progress. An approved booking cancellation closes the checklist as cancelled; finished steps stay as a record.
- **Visibility** follows the booking: the lead's data scope, plus the person who requested the booking. Sales roles and CRM executives work on checklists; Finance reads them.
- Each change writes an audit record, and done steps, the start and the completion appear on the lead timeline.

## Consequences

- Defaults to confirm: the seven steps and their due days, completion on required steps only, skipping optional steps only, and who may read, work on and change the checklist.
- Not built yet: reminders or tasks for steps that come due, attaching documents to a step (Milestone 4.4), and checklists for bookings approved before this milestone (none exist in production).
