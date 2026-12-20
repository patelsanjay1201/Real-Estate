# ADR 0032: Approval limits by role, with rule snapshots

Date: 20 Dec 2026. Status: accepted (Marketing M0). Initial limits to be set by the owner.

## Context

Campaign budgets (Milestone M3) need approval by someone whose role allows the amount, for example a Marketing Manager up to ₹50,000 and an Org Admin up to ₹5,00,000. Limits change over time; a request waiting for a decision must not be approved under a looser limit than the one it was sent for, nor under a limit that has since been lowered.

## Decision

- **Rules per role and action.** `approval_rules` holds, per organization, action (`budget` for now) and role, the most that role may approve in minor units (null means no limit) and the organization's currency. Rows are never edited: a change retires the old row (`active = false`, `retired_at`) and inserts the next version. One active rule per role and action (partial unique index). The app role may change only `active` and `retired_at`.
- **The Owner has no limit**, always, and cannot be given a rule. Until other limits are set, only the Owner may approve.
- **A member's limit** is the widest of their roles' active limits in the request's currency. Another currency is never covered.
- **Snapshots.** `ApprovalLimits.snapshot()` returns the rules in force; a request stores it. `ApprovalLimits.check()` allows a decision only if the decider is within today's rule **and** the snapshot's, so the stricter applies. It returns the rule relied on (role, rule id, version, limit) to store with the decision, plus the snapshot's rule.
- **Maker-checker.** `check()` refuses the requester as decider; the request tables in M3 also enforce it with a database check, as bookings and payments do.
- **API.** `GET /approval-rules` and `PUT /approval-rules/{action}` (the full set for the action; roles left out lose their limit). Both need the new permission `approval_rule:manage` (Owner and Org Admin). Every change is audited with before and after.

## Consequences

- M0 adds the rules and the check; nothing uses them yet. M3 budget requests store the snapshot and call the check.
- Routing a request to the people who may approve it is an M3 query over the same rules.
- A role's limit applies to everyone with that role; per-person limits would need another rule kind.
