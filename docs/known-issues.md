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
