# Known issues and open items

| Item | Impact | Plan |
| --- | --- | --- |
| TOTP MFA not built | Owner, Admin and Finance accounts rely on passwords only | Milestone 1.1b, before any production tenant |
| Password reset not built | A locked-out user needs an admin to re-invite them | Milestone 1.1b |
| Access tokens are HS256 (shared secret) | Fine for one API; other services cannot verify tokens without the secret | Move to asymmetric keys (ES256 with `kid` rotation) when a second service verifies tokens |
| Email has only `log` and `smtp` adapters | Invitations are not delivered unless SMTP is configured | Matches the free-first plan; provider adapters added in Phase 2 |
| No browser end-to-end tests in CI | UI regressions can slip through | Add Playwright in Milestone 1.3, once lead flows exist |
| Hierarchy records cannot be deleted or archived | Typos need renaming instead | Add archive (soft delete) with checks for children and members |
| Rate limiting counts per IP and route only | Per-user and per-API-key limits from the design are not in place yet | Add with API keys in Phase 2 |
| `app.rls_bypass` session flag | Any code path that sets it skips RLS | Used only by organization provisioning and invitation acceptance, both audited; reviewed in every PR |
| Holds expire lazily | An expired hold is closed the next time anyone reads or acts on that unit or lists units, not at the exact expiry time; no one is notified | Add a BullMQ scheduled job (and a notification to the holder) with the workflow engine in Phase 2 |
| Price lists cannot be deleted | Abandoned drafts stay in the list | Add discard for DRAFT and REJECTED lists |
| Inventory grid loads all units of a project in the browser | Fine to a few thousand units; slow beyond that | Load per tower and add server-side counts when a project exceeds ~5,000 units |
| Price lists set one list price per unit | No price components yet (PLC, floor rise, parking, GST, stamp duty) | Add a cost-sheet model with the booking module (Phase 4); needs your rules per project |
| Branch and company scope need a branch on the member | A Sales Head, Marketing Manager, Finance or CRM user with no branch set sees only their own leads | Set each member's branch on the Members page. Safe default chosen on purpose: show less, never more |
| No automatic lead assignment or SLA timers yet | New leads belong to whoever enters them | Phase 2: assignment rules, response SLA and escalation with BullMQ |
| Task reminders are in-app only | Overdue tasks show in the sidebar badge, the overview and the Tasks page, but nobody gets an email or WhatsApp nudge, and managers are not alerted | Phase 2: scheduled reminder and escalation jobs (BullMQ) through the notification port |
| A task on a lead goes only to the lead's owner or to the person creating it | A manager cannot hand one lead task to a colleague without reassigning the lead | Safe default so nobody sees a customer outside their data scope. Revisit if you want shared lead work (for example a site-visit helper) |
| Tasks have no recurrence or bulk actions | Repeating to-dos must be added one by one | Add with the workflow engine |
| Duplicate detection matches the phone number only | The same person entered with two different numbers becomes two contacts | Phase 2: fuzzy matching (email, name) and a merge tool that keeps both attributions |
| Pipeline settings have an API but no screen yet | Renaming stages or changing allowed moves needs an API call | Add a settings screen with the workflow builder |
| Lead score is entered by hand | No predictive score yet | AI-suggested score (stored as AI_SUGGESTED) in Phase 3 |
