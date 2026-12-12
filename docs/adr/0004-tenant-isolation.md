# ADR 0004: Tenant isolation in two layers

Status: accepted (2026-12-12)

1. Application: the tenant comes from the verified access token. Every query filters by `organizationId`, and every request re-reads the membership.
2. Database: PostgreSQL row-level security on every tenant table, `FORCE`d, with the API connecting as `reos_app`, which is neither owner nor superuser. `PrismaService.tenant()` sets `app.org_id` and `app.user_id` per transaction with `set_config(..., true)`, so values never leak across pooled connections.

`PrismaService.platform()` sets `app.rls_bypass` for audited platform operations only: provisioning an organization and accepting an invitation. Cross-tenant reads return 404, not 403, so record existence is not revealed. Tests: `apps/api/test/tenant-isolation.api-spec.ts`.
