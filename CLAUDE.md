# CLAUDE.md

Guidance for Claude (and other coding agents) working in this repository.

## What this is

Real Estate OS: a multi-tenant, AI-assisted operating system for real estate developers, covering projects, inventory, leads, CRM pipeline, site visits, bookings, payments and post-sales. It is a production system, not a demo. Correctness, security and tenant isolation come before speed.

- Design package (PRD, architecture, schema, API, integrations, AI agents, workflows, security, roadmap): https://claude.ai/artifact/7x1RN9XSiUXigcjoG9eo9j
- Progress: `docs/module-checklist.md`. Open problems: `docs/known-issues.md`. Decisions: `docs/adr/`.

## Stack

| Layer | Choice |
| --- | --- |
| Monorepo | pnpm workspaces (`apps/*`, `packages/*`), Node 22 |
| API | NestJS 11, TypeScript strict, REST under `/api/v1`, OpenAPI at `/api/docs` (not in production) |
| Web | Next.js 16 App Router, React 19, Tailwind 4; `/api` is proxied to the API |
| Database | PostgreSQL 16 with Prisma 6 (pinned, see ADR 0002), schema in `packages/db/prisma/schema.prisma` |
| Infrastructure | Redis (rate limits now, BullMQ queues later), Docker Compose for local services |

Do not add a new framework, database or service without a clear reason recorded in an ADR.

## Commands

```bash
docker compose up -d                                  # Postgres, Redis, Mailpit
pnpm install
pnpm --filter @reos/db migrate:deploy                 # needs MIGRATION_DATABASE_URL
pnpm --filter @reos/db build                          # prisma generate + compile
pnpm --filter @reos/api start:dev                     # API on :4000
pnpm --filter @reos/web dev                           # web on :3000

pnpm --filter @reos/api lint && pnpm --filter @reos/api typecheck
pnpm --filter @reos/api test                          # unit
pnpm --filter @reos/api test:api                      # API + authorization matrix + tenant isolation (real Postgres and Redis)
pnpm --filter @reos/web lint && pnpm --filter @reos/web typecheck && pnpm --filter @reos/web build

# New migration: edit schema.prisma, then
cd packages/db && npx prisma migrate dev --name <change> --create-only   # then add RLS/grants SQL, then migrate deploy
```

API tests truncate `reos_test` and flush Redis DB 15. Never point them at real data.

## Non-negotiable rules

### Tenant isolation
- Every tenant-owned table has `organization_id`, a `FORCE`d row-level security policy, and grants for `reos_app`, all in the migration that creates it. Child tables reference parents with composite keys `(organization_id, parent_id)`.
- The API connects as `reos_app` (not the owner, not a superuser). All database access goes through `PrismaService`: `tenant(ctx, fn)` for normal work, `asUser`/`global` for login-time and global tables, `platform` (RLS bypass) only for audited platform operations.
- The tenant comes from the verified token (`@Tenant() ctx`), never from the URL or body. Always filter by `ctx.organizationId` as well, even though RLS also enforces it.
- Another tenant's record returns 404, never 403.
- Every new endpoint gets tenant-isolation tests and rows in the authorization matrix test.

### Authorization
- Protect routes with `@RequirePermissions('resource:action')`. New permission keys go in `packages/db/src/catalog.ts`, and system roles are re-synced to every organization on API start.
- Nobody may grant a permission they do not hold (`assertNoEscalation`). Data scope and approval limits are enforced in services, not guards.
- Sensitive actions (prices, bookings, refunds, financial records, bulk messages) require explicit approval: maker-checker, where the approver is not the submitter.

### Data and API
- Schema changes only through Prisma migrations; CI fails on drift. Never edit an applied migration that has been pushed.
- UUIDv7 ids; `timestamptz` in UTC, displayed in the organization's timezone; money as integer minor units (`BigInt`, sent as strings) plus a currency code; `version` for optimistic locking.
- Critical state changes (inventory, holds, bookings, payments) run in one transaction with row locks or database constraints that make conflicts impossible, not just unlikely.
- Write an audit record in the same transaction as every important change (`AuditService.record`). The audit log is append-only.
- Controllers stay thin: DTOs validate input (`class-validator`, whitelist, forbid unknown), services hold business rules, response mappers shape output. Never return Prisma models or secrets (password hashes, tokens) directly.
- Errors are RFC 9457 problem details with a stable `code` (`common/errors.ts`).
- Lists use cursor pagination (`PageQuery`, `toPage`) and server-side filtering.

### Third-party services: free first, switchable, never faked
- Every external capability (email, LLM, storage, WhatsApp, telephony, voice, ad platforms, property portals) is a port with adapters selected by a `*_PROVIDER` environment variable. See `docs/integrations.md` and ADR 0005.
- The default adapter must be free or self-hosted (for example Mailpit or SMTP, Ollama, a local folder, a console adapter). The owner does not want paid API keys during the build.
- Credentials come only from environment variables or a secret store. Never hardcode or log them.
- An unconfigured or placeholder adapter must say so ("Not connected", `delivered: false`). Never present mock or sandbox data as live data.
- Property portals: only official APIs, authorized feeds, lead-alert emails or exports. No scraping.

### AI agents (Phase 3 onward)
- Agents act only through typed backend tools that run the same authorization, validation and audit as the REST API. They never get database credentials or raw SQL.
- AI output is stored as `AI_SUGGESTED` until a person or rule accepts it. Agents never invent prices, availability, payment status, legal facts or commitments; they state only what tool results contain.

### Frontend
- Reusable components in `apps/web/src/components`. Every data view handles loading, empty, error and success states, and is keyboard and screen-reader accessible.
- Show only features that work. Do not add navigation items or widgets for modules that do not exist yet.

## How to work here

1. Read the relevant design section, the module checklist and the known issues first.
2. Work in small, tested increments on a branch. Do not rewrite working modules without a reason.
3. A module is done only when it meets the Definition of Done: schema and migration, APIs, authorization, validation, audit, frontend, passing tests, updated docs. Never call something done when it is only written and not tested.
4. When something fails, find the root cause, fix it, re-run the failing tests, and record anything unresolved in `docs/known-issues.md`.
5. If a business rule is unclear, choose a safe default, write it down, and flag it. Do not silently invent critical rules.
6. Update `docs/module-checklist.md`, and add an ADR for any significant decision.
