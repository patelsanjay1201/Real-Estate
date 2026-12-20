# M3 Budgets with approvals and alerts: resume note (20 Dec 2026)

Branch: `claude/project-thread-nhj3kc` (from main after M2, commit 47f0235). Draft PR open.

## Done
- Schema + migration `20261220121850_campaign_budgets` (applied locally, drift check clean):
  `campaign_budgets` (versions; requested daily/total, carried, approved daily/total kept apart; currency; rule_snapshot, routing, decision_basis; reduction apply_due_at/applied_at),
  `campaign_spend` (one row per campaign/day/source, replaced not added), `budget_settings` (thresholds 80/100, daily over plan 20%, safety buffer 5%, auto-pause off, apply within 60 min, notify/email),
  `budget_alerts` (one per budget version and key). DB checks: maker-checker, one approved and one waiting per campaign, status only moves forward (trigger), forced RLS, column grants, `organizations_with_budget_work()` for the job.
- Permissions in catalog: budget:request, budget:approve, budget:change, spend:manage (Owner, Org Admin, Marketing Manager all; Marketing Executive request; Finance approve).
- `apps/api/src/modules/budgets/budget-rules.ts`: exposure (daily × days left + past days at the previous approved rate), isReduction, daily plan, due alerts (thresholds, buffer, over limit, daily over plan), pacing with missing days, split check.

## Next
1. Unit tests for budget-rules.
2. BudgetsService: request (snapshot + routing via ApprovalLimits, owner fallback, notify), approve/reject/send back/withdraw (row locks, stricter limit), reductions (apply at once, apply_due_at, block increases until confirmed applied), waiting-for-me list.
3. SpendService (PUT per day, audited, alerts evaluated in the same transaction), summary/pacing, BudgetSettingsService (GET/PUT, approval_rule:manage).
4. Alerts job every 15 min (BullMQ): alerts + pause campaign when a lowered budget is not applied in time, or at the buffer when auto-pause is on. Notices say Ads Manager is not connected, pause it there too.
5. Campaigns: PAID campaign cannot become Active without an approved budget; block resume after auto-pause.
6. Web: Budget card on campaign page, budgets waiting for me, settings, spend columns on list.
7. API tests (~70) incl. tenant isolation and matrix; update existing role-holder assertions for new permissions.
8. ADR 0036, module checklist, known issues (USD budgets only approvable by Owner until USD limits exist; GST excluded).
