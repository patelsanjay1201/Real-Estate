# ADR 0002: Prisma 6 for now

Status: accepted (2026-12-12)

Prisma 7 is current and 8 is in release candidate. We pin Prisma 6.19 because its client, migrations and `uuid(7)` defaults are stable and well understood, and Milestone 1.1 needs none of the newer features. Revisit when Prisma 8 is stable: an upgrade plan with driver adapters and `prisma.config.ts`.
