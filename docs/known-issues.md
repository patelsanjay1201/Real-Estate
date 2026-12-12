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
