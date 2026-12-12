# ADR 0001: Modular monolith

Status: accepted (2026-12-12)

One NestJS codebase with clear module boundaries and two process types (API, worker), one PostgreSQL database. Bookings and payments need single-transaction consistency, and the team is small. Modules talk through public services and domain events, never each other's tables, so any module can be extracted later.
