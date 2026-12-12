# ADR 0008: Lead assignment rules

Status: accepted (Milestone 2.3)

## Context

Leads from lead sources without an owner, and CSV import rows without an owner, used to arrive unassigned, so someone had to share them out by hand. The design calls for assignment rules (round robin, project, source, load) that respect inactive users, and the critical-scenario list requires that "lead assignment follows rules and respects inactive users". Leads can arrive at the same moment from several sources, so turn-taking has to stay fair under concurrency.

## Decision

1. **Ordered, first-match rules.** An `assignment_rules` row has optional filters (a set of sources, one project), a method and an ordered pool (`assignment_rule_members`). Active rules are tried by `position`; the first one whose filters match and that has at least one eligible member wins. A lead that matches nothing stays unassigned.
2. **When rules apply.** Only when a lead is created without an owner: a lead source with no owner, an import row with no owner and no default owner. A source's own owner, a named import owner and manual entry (owner is whoever enters it) always win. Repeat inquiries keep the existing lead's owner.
3. **Methods.** `ROUND_ROBIN`: the next eligible member after `last_member_id` in pool order. `LEAST_LOADED`: the eligible member with the fewest open leads (any open stage), ties broken in round-robin order.
4. **Eligibility is checked at assignment time.** A member must be ACTIVE and hold a role with `lead:update`. Deactivated members, or members who lost that permission, are skipped without editing the rule; a rule with nobody eligible falls through to the next rule. The settings page marks such members and flags "Nobody available".
5. **Concurrency.** The chosen rule's row is locked (`SELECT … FOR UPDATE`) inside the lead's own transaction, then re-read, so simultaneous leads take turns in strict order. The test sends 12 leads at once to a 3-person pool and expects exactly 4 each.
6. **Auditing.** The lead's timeline gets an `ASSIGNED` activity (origin SYSTEM) naming the rule, the audit log gets `lead.assigned` with the rule id, and rule changes are audited (`assignment_rule.created/updated/enabled/disabled/reordered/deleted`).
7. **Who may edit.** `assignment:read` (Owner, Admin, Sales Head, Sales Manager) and `assignment:manage` (Owner, Admin, Sales Head). A pool may contain only members within the editor's own data scope, like manual assignment.

## Consequences

- Counters on the rule (`last_member_id`, `assigned_count`, `last_assigned_at`) change on every assignment without bumping `version`, so editing a rule is not blocked by leads arriving.
- Language-based routing from the design waits until leads record a preferred language.
- The response SLA (reminders and escalation when an owner does not respond in time) builds on this and comes next, with the background job queue.
