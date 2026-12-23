# ADR 0036: Campaign budgets, spend and alerts

Date: 23 Dec 2026. Status: accepted (Marketing M3).

## Context

Paid campaigns need a budget someone else approves, within what their role may approve (ADR 0032). Ad platforms report and stop spend with a delay, so no budget can be a guaranteed real-time ceiling. Meta and Google are not connected yet (free first, ADR 0005): spend is typed in by hand and budget changes are made in Ads Manager.

## Decision

- **Versions.** `campaign_budgets` keeps every version per campaign (number 1, 2, 3 ...), never deleted. Requested daily, requested total exposure, approved daily and approved total exposure are separate columns; platform-reported spend lives in `campaign_spend`. Currency is the ad account's (USD stays USD); amounts exclude GST. At most one version in force (`APPROVED`) and one waiting (`REQUESTED`) per campaign (partial unique indexes). Status moves only forward, enforced by a trigger: a request is approved, rejected, sent back or withdrawn once; an approved version is only superseded.
- **Total exposure** is what approval limits apply to: the lifetime amount, or the daily amount times the days left, plus the days already past at the previous approved daily amount (capped by its total; at the new amount when there was none). It is an internal approval figure, not a billing limit.
- **Routing and decisions.** A request stores the approval rules in force (snapshot) and who it was sent to with the rule each could decide it under: members with `budget:approve` whose limit covers it, or the Owner when none does. Approving, rejecting and sending back use `ApprovalLimits.check`, so the stricter of the rules at request and today's applies and the requester never decides (also a database check). An approver may approve less than asked; for a daily budget the days are fixed at request, so the total follows exactly. Rejecting and sending back need a reason. Two approvers at once: the campaign row lock and status check leave one decision.
- **Reductions.** A change that gives the campaign less of everything (same type and currency, no higher daily or total, no earlier start, no later end) applies at once for a member with `budget:change`, as a `REDUCTION` version with no decider. It must be applied in Ads Manager and confirmed ("Done in Ads Manager") within the organization's deadline (default 60 minutes). Until then more money cannot be asked for. Past the deadline the job raises `not_applied` and pauses an active campaign here; it cannot be started again until the reduction is confirmed. Anyone else's lower amount is an ordinary request.
- **Spend.** One row per campaign, day and source (`MANUAL` now; `META` and `GOOGLE` reserved for sync), replaced not added, so corrections are never counted twice. Only today or earlier; zero corrects a wrong day. Every change is audited with before and after. Spend in another currency is never added to a budget; missing days are listed, never estimated.
- **Alerts.** `budget_alerts` holds one row per budget version and key: `threshold:<n>` (default 80 and 100), `buffer` (default 5% before the total), `over_limit`, `daily:<date>` (a day more than 20% above plan) and `not_applied`. They are raised in the same transaction as the spend or decision that causes them, and by a job every 15 minutes, and notify the campaign owner, the requester and (setting) the approver, in the app and by email (setting). With auto-pause on (off by default) the buffer and over-limit alerts pause the campaign here; notices say to pause it in Ads Manager too, because the platforms are not connected.
- **Starting a campaign.** A paid campaign cannot become Active without a budget in force; nor while a reduction is past its deadline, nor (with auto-pause) once spend reached the buffer.
- **Settings** per organization in `budget_settings`: thresholds, daily-over-plan percent, safety buffer, auto-pause, apply deadline, notify approver, email. Read with `campaign:read`, changed with `approval_rule:manage` (Owner, Org Admin), audited.
- **Permissions.** `budget:request` (Owner, Org Admin, Marketing Manager, Marketing Executive), `budget:approve` (those but the Executive, plus Finance), `budget:change` and `spend:manage` (Owner, Org Admin, Marketing Manager). Every budget endpoint also needs `campaign:read` and follows the campaign's data scope; another organization's records are not found.

## Consequences

- Approval limits (ADR 0032) now take effect. They are in the organization's currency, so a USD budget can only be approved by the Owner until limits in other currencies exist.
- The campaign statuses Waiting for approval, Approved and Rejected stay unused: the budget carries its own status.
- When spend sync arrives, synced rows go in with their source and `synced_at`, replaced per day the same way; the alert rules do not change. With in-app ads, a reduction is sent to the platform and confirmed by its answer instead of by a person.
