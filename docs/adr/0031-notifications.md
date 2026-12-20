# ADR 0031: In-app notifications with an email outbox

Date: 20 Dec 2026. Status: accepted (Marketing M0).

## Context

SLA escalations went by email only. With the default `log` adapter nobody received them, and an email could be lost if the server stopped between saving the step and sending (known issues). The marketing module needs the same thing for post approvals, publishing failures, festival reminders and budget alerts, so a notification centre is built once, before any marketing screen.

## Decision

- **One notice per member, in the same transaction.** `notifications` holds a member's notice (kind, title, body, an in-app link, the entity it is about). `notify(tx, …)` writes it inside the transaction of the change that causes it, so a notice exists exactly when the change does.
- **Never twice.** Each notice has a dedupe key, unique per organization and member (for SLA steps: lead, deadline and step). Retries and simultaneous calls add nothing. Inserts do not read the row back, so a member's request or the system can notify someone else.
- **Private to the member.** Forced row-level security: a member reads and marks only their own notices (`app_is_own_member`); anyone working in the organization may insert one. The email job reads every notice of the organization it works in and says so with `app.system_job` (`PrismaService.systemJob`), never set by a request. The app role may change only `read_at`.
- **Email through an outbox.** `notification_emails` holds one row per notice that should be emailed. A BullMQ job every 30 seconds claims due rows (`FOR UPDATE SKIP LOCKED`), marks them `SENDING` with a 10-minute lease and commits before sending. Errors are retried after 1, 5, 15 and 15 minutes, five tries in all, then `FAILED`. A row still `SENDING` after its lease means the process stopped mid-send: it is marked `FAILED` and not retried, so an email can be lost but never doubled. `EMAIL_PROVIDER=log` gives `SKIPPED` with "not connected", never `SENT`. Inactive members are skipped.
- **Immediate where it matters.** The SLA sweep writes its notices and then sends their emails at once (`sendFor` with the new rows); anything that fails there is picked up by the job.
- **API.** `GET /notifications` (cursor paged, newest first, `unread=true`), `GET /notifications/unread-count`, `POST /notifications/{id}/read`, `POST /notifications/read-all`. Being signed in is enough; another member's notice is 404.

## Consequences

- SLA alerts now reach people in the app even without email, which closes that known issue. The SLA emails' wording is unchanged.
- WhatsApp or push copies, per-member preferences and digests are not built; they would be more outbox channels on the same notice.
- Notices are kept forever (no delete grant). A retention job can be added if the table grows large.
