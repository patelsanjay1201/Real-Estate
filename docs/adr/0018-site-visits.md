# ADR 0018: Site visits own their task and nudge the pipeline

Date: 2026-12-13. Status: accepted.

## Context

Phase 4 starts with site visits: a customer comes to see a project, hosted by a salesperson. The pipeline already has "Site visit scheduled" and "Site visit completed" stages, and tasks already drive a lead's next follow-up.

## Decision

- A `site_visits` table (tenant-owned, FORCE RLS, composite keys to the lead, project, host and task; no DELETE grant: visits are cancelled, never deleted). Status is SCHEDULED, COMPLETED, NO_SHOW or CANCELLED; the database requires an outcome on a completed visit and a closing time exactly when it is no longer scheduled.
- Each scheduled visit creates one SITE_VISIT task for the host, due at the visit time. The visit owns it: rescheduling moves it, the outcome completes it, cancelling cancels it, and the tasks API refuses to change its time, assignee, type or status directly (`TASK_BELONGS_TO_VISIT`). So the host's task list, the lead's next follow-up and the visit can never disagree.
- The host is the lead's owner or the person scheduling, the same rule as tasks on a lead (a host sees the customer's details).
- Scheduling and completing move the lead to the matching stage only when the configured pipeline allows that move and the stage's required fields are met. Otherwise the stage is left alone: a visit is never refused because of the pipeline, and nobody's custom pipeline is bypassed.
- A completed visit counts as contact (last interaction) and as a first response for the SLA. A no-show leaves the stage, so the visit can be booked again.
- Lead lifecycle: closing a lead cancels its scheduled visits; reassigning hands the previous owner's scheduled visits to the new owner with their tasks; merging moves all visits to the surviving lead.
- Permissions `visit:read` and `visit:manage`, given to every role that works leads; the CRM executive can read. Data scope: visits of leads in your scope, plus visits you host.

## Consequences

- No new background job: reminders are the host's task. Customer reminders need WhatsApp templates (paid) and are deferred.
- The voice agent's planned `book_site_visit` tool will call the same service, so it gets the same rules and audit.
