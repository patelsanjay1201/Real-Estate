# ADR 0003: Database conventions

Status: accepted (2026-12-12)

- UUIDv7 primary keys (time-ordered, so cursor pagination by id follows creation order)
- snake_case tables and columns via Prisma `@map`; `timestamptz(3)` in UTC; display in the organization's timezone
- Every tenant table has `organization_id`. Child tables reference parents with composite keys `(organization_id, parent_id)`, so a child cannot point at another tenant's parent.
- `version` column for optimistic locking on mutable business records
- Money as integer minor units plus a currency code (from Milestone 1.2)
- Schema changes only through migrations; CI fails if the schema and migrations drift
