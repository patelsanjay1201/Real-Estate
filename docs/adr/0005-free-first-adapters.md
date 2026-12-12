# ADR 0005: Free-first, configurable third-party adapters

Status: accepted (2026-12-12)

The owner wants no paid API keys during the build and the freedom to swap any provider. Every external capability is a port with adapters selected by a `*_PROVIDER` variable. Each port has a free or self-hosted default, and placeholder adapters never claim to deliver. See docs/integrations.md.
