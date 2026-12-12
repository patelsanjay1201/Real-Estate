# Module checklist

Definition of Done: see the project instructions, section 21. "Done" here means all of them hold.

| Milestone | Module | Status | Notes |
| --- | --- | --- | --- |
| 1.1 | Authentication | Built, tested | Login, rotating refresh with reuse detection, logout, lockout, organization switch. MFA and password reset are open (known issues). |
| 1.1 | Organization hierarchy | Built, tested | Organization, Company, Branch, Department, Team; create, list, update. Delete and archive not yet. |
| 1.1 | Users and members | Built, tested | Invite, accept, update roles, deactivate; last-owner and escalation rules. |
| 1.1 | Roles and permissions | Built, tested | 9 system roles seeded per organization, custom roles, no privilege escalation. |
| 1.1 | Audit log | Built, tested | Append-only at the database grant level; written in the same transaction as the change. |
| 1.1 | Web app shell | Built, verified by hand | Sign-in, invitation accept, app shell, organization, members, roles, audit pages. No automated browser tests yet. |
| 1.2 | Projects and inventory | Built, tested | Projects (forward-only status), towers, unit types, units, bulk import (all-or-nothing with row errors), block/unblock, time-limited holds (one active hold per unit, enforced by row lock and a partial unique index), price lists with maker-checker approval. Units become BOOKED/SOLD only through the booking module (Phase 4). |
| 1.3 | Leads and pipeline | Built, tested | Contacts deduplicated by phone (E.164), leads with original source and campaign kept, repeat inquiries logged on the open lead instead of duplicating it, configurable pipeline (16 default stages, allowed moves, required fields per stage; booking stages reserved for the booking module), assignment within data scope, notes and call logs, append-only customer timeline, consent and do-not-disturb flags. Data scope (own, team, branch, company, organization) enforced in every query. Team membership API and UI added. |
| 1.4 | Tasks and follow-ups | Built, tested (awaiting review) | Tasks with type, priority, due time and assignee, optionally on a lead. Overdue, today and upcoming follow the organization timezone. Give tasks to yourself, or with `task:assign` to people in your data scope. Done (with an outcome), cancel (with a reason), reopen. A lead's follow-up time is one automatic follow-up task for its owner (a partial unique index allows only one open); the lead's next follow-up is always its earliest open task. Reassigning a lead moves its open tasks; closing a lead cancels them. Completed lead tasks go on the timeline. Web: Tasks page, Tasks card on each lead, overdue badge in the sidebar, My tasks on the overview. Reminders are in-app only for now. |

## Test status (Milestones 1.1 to 1.4)

- Unit: 11 tests, passing (3 for the organization-timezone day boundaries, including a daylight-saving day)
- API, authorization matrix and tenant isolation: 510 tests, passing (local run against PostgreSQL 16 and Redis 7). Milestone 1.2 added 161: inventory business rules, 10 simultaneous holds on one unit (exactly one wins), hold expiry, maker-checker, import validation, a role × endpoint matrix for every inventory endpoint, and cross-tenant checks. Milestone 1.3 added 120: duplicate and repeat-inquiry handling, pipeline rules, data scope for every role type, assignment rules, the append-only timeline at the database level, a role × endpoint matrix and cross-tenant checks. Milestone 1.4 added 88: task rules, due buckets that move when the organization changes timezone, assignment within scope, lead follow-up sync (create, change, clear, reassign, close), one open automatic follow-up per lead, a role × endpoint matrix and cross-tenant checks.
- Web: lint, typecheck and production build pass; the flows (including creating a project, importing 48 units, a hold, a block and a price list submission) were checked in headless Chrome. Milestone 1.4: a follow-up from a call log, an overdue task, marking it done with an outcome, the sidebar badge and the timeline entry were checked in headless Chrome
