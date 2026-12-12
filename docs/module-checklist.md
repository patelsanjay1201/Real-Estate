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
| 1.2 | Projects and inventory | Not started | |
| 1.3 | Leads and pipeline | Not started | |
| 1.4 | Tasks and follow-ups | Not started | |

## Test status (Milestone 1.1)

- Unit: 8 tests, passing
- API, authorization matrix and tenant isolation: 141 tests, passing (local run against PostgreSQL 16 and Redis 7)
- Web: lint, typecheck and production build pass; the flows were checked by hand in headless Chrome
