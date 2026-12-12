# Real Estate OS

A multi-tenant operating system for real estate developers: lead capture, CRM and pipeline, site visits, bookings, payments and post-sales, with AI agents that act only through audited backend tools.

The full design (PRD, architecture, schema, API, integrations, AI agents, workflows, security, roadmap, testing) is in the design package: https://claude.ai/artifact/7x1RN9XSiUXigcjoG9eo9j

## Status

Milestone 1.1 **Foundation and identity**: built, and its automated tests pass locally. See [docs/module-checklist.md](docs/module-checklist.md) and [docs/known-issues.md](docs/known-issues.md).

## Layout

| Path | What it is |
| --- | --- |
| `apps/api` | NestJS REST API (`/api/v1`, OpenAPI at `/api/docs` outside production) |
| `apps/web` | Next.js staff dashboard; proxies `/api` to the API |
| `packages/db` | Prisma schema, SQL migrations (including row-level security), permission catalog |
| `docs/` | Architecture decisions, integrations, checklists |

## Run it locally

Requirements: Node 22, pnpm 10, Docker.

```bash
docker compose up -d                      # Postgres 16, Redis 7, Mailpit
cp .env.example apps/api/.env
cp .env.example packages/db/.env
pnpm install
pnpm --filter @reos/db migrate:deploy
pnpm --filter @reos/db build

# Create your first organization and owner (password read from the environment)
OWNER_PASSWORD='choose-a-long-password' pnpm --filter @reos/api provision -- \
  --name "Your Company" --slug yourco --owner-email you@example.com --owner-name "Your Name"

pnpm --filter @reos/api start:dev         # http://localhost:4000/api/docs
pnpm --filter @reos/web dev               # http://localhost:3000
```

Invitation emails go to the console with `EMAIL_PROVIDER=log`, or to Mailpit (http://localhost:8025) with `EMAIL_PROVIDER=smtp` and `SMTP_URL=smtp://localhost:1025`.

## Tests

```bash
pnpm --filter @reos/api test        # unit
pnpm --filter @reos/api test:api    # API, authorization matrix, tenant isolation (needs Postgres and Redis)
```

API tests use the `reos_test` database and Redis DB 15, and they truncate both. Never point them at real data.

## Third-party services

Everything runs without paid API keys. Each external capability is an adapter chosen by configuration. See [docs/integrations.md](docs/integrations.md).
