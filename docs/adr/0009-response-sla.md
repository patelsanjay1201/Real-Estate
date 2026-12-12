# ADR 0009: Response SLAs and the first background job

Status: accepted (Milestone 2.4)

## Context

A lead that nobody calls quickly is usually lost. The design asks for response SLA timers with escalation levels (remind the owner, notify the manager, reassign) and says timers must survive queue loss. This is also the first background job in the system.

## Decision

1. **Which leads.** The clock starts when a lead is captured from a lead source (with or without an owner). Manual entry (the person entering it is already in contact) and CSV imports (old backlog, as agreed for Milestone 2.2) do not start one. Reassigning a lead nobody has called yet restarts the clock for the new owner.
2. **What counts as a response.** The first logged call of any outcome (an unanswered attempt still shows effort), or any stage move. A note does not count.
3. **Working hours.** Deadlines are counted in working minutes between the organization's working-day start and end, in its timezone, every day (default 09:00 to 20:00, 30 minutes to respond). A lead at 11 pm is due 30 minutes after opening the next morning. Holidays and different hours per weekday are not modelled yet.
4. **Escalation steps**, each `slaEscalateMinutes` working minutes apart (default 30): (1) email the owner, or the sales leaders if there is no owner; (2) email the managers of the owner's teams, or, if they have none, active members who can assign leads company- or organization-wide; (3) only if the organization switches on auto-reassign, hand the lead to someone else through the assignment rules, skipping the current owner, with a fresh deadline. Every step writes an `SLA_ESCALATED` timeline entry and a `lead.sla_escalated` audit record.
5. **Timers live in PostgreSQL, the schedule in BullMQ.** Each lead stores `sla_next_at`. A BullMQ job scheduler runs a sweep every minute (one run per minute across all API processes). The sweep asks a SECURITY DEFINER function, `organizations_with_sla_due(now)`, which organizations have due leads. The function returns organization ids only, the same pattern as ADR 0007. Then, in a normal tenant transaction per organization, the sweep locks due leads with `FOR UPDATE SKIP LOCKED` and advances each one step. Losing Redis loses at most a minute; no per-lead delayed jobs exist to lose.
6. **Exactly-once steps, at-most-once email.** A step is committed before its emails are sent. A crash between the two can drop an email, but a step is never repeated and never double-sends.
7. **Free first.** Emails go through the existing `EMAIL_PROVIDER` port (log by default, any SMTP such as Mailpit or a free Brevo account). In-app, the lead page and list show "First call overdue". WhatsApp and push notifications come with the notification module.

## Consequences

- `JOBS_ENABLED=false` turns background jobs off in a process. Tests run that way and call `SlaService.sweep(now)` with their own clock. A separate worker process can later run the same module.
- `INTAKE_FIRST_CALL_MINUTES` is gone. A captured lead's first-call task is now due at its response deadline, or 30 minutes out when SLAs are switched off.
