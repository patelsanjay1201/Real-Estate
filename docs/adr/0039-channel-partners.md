# ADR 0039: Channel partners, lead protection and commissions

Date: 23 Dec 2026. Status: accepted for the build. The business rules marked "default" are safe defaults chosen during the build and still need the owner's confirmation.

## Context

Brokers bring customers and are paid when those customers book. Two things cause disputes: who brought a customer first, and what is owed. Partners also need to register customers themselves without seeing the CRM.

## Decision

- **Partner registry.** A partner firm is Pending, Active or Suspended. It is activated only with a RERA agent registration number and commission terms. PAN and GSTIN are masked except for members with `partner:commission:manage`.
- **Protection belongs to the customer, not the lead.** A registration is Protected when the customer (matched by phone, second phone or email) has no open lead in the organization and no running protection for another partner. It then creates a lead through the normal lead entry path. Otherwise it is recorded as a duplicate on the existing lead's timeline, and no second lead is made.
- **One running protection per customer.** Advisory locks on the customer's phone and email plus a partial unique index make two simultaneous registrations end with one winner.
- **Protection window (default):** 90 days, one setting for the organization (1 to 730). A change affects new registrations only. It covers every project, and still counts if the customer comes back directly or their lead was closed. It ends at expiry, or earlier when released with a reason by a member with `partner:release`.
- **Commission (defaults):** a percentage of the booking's agreed price, or a fixed amount, on the terms in force on the day of registration. It is drafted when the booking is confirmed, if the customer was protected when the booking was requested. The agreed price is taken to exclude GST and stamp duty, because the app holds no tax breakdown. GST and TDS on the commission are not worked out. It does not wait for the customer's payments.
- **Maker and checker.** Draft, Waiting for approval, Approved, Paid. The approver is never the sender. A changed amount needs a reason and cannot exceed the agreed price. The app records payments and never moves money.
- **Cancelled bookings.** An unpaid commission is cancelled. A paid one stays Paid, is flagged "To get back", and Finance is told.
- **Suspension** stops new registrations and portal sign-in at once. Running protections and commissions stay, for a person to decide.
- **Merging leads** moves registrations to the surviving customer. When two partners each have a running protection the merge is refused until one is released, so the software never picks a winner.
- **Partner portal** at `/partner`, built like the customer portal (ADR 0023) with its own tokens, codes and sessions. It shows only what the partner typed, the stage name while the customer is protected or has a commission, and an amount only once it is approved. A duplicate says only that the customer is already known, never who owns the lead.

## Permissions

| Permission | Roles |
| --- | --- |
| `partner:read` | Owner, Org Admin, Sales Head, Sales Manager, Marketing Manager, Finance |
| `partner:manage` | Owner, Org Admin, Finance |
| `partner:release` | Owner, Org Admin, Sales Head |
| `partner:commission:manage` | Owner, Org Admin, Finance |
| `partner:commission:approve` | Owner, Org Admin, Sales Head, Finance |

Registrations are also limited by lead scope and commissions by booking scope. Finance has no `lead:read`, so it sees commissions but not registered customers.

## Consequences

- The portal necessarily tells a partner that a phone number is already known. Attempts are limited to 20 a minute.
- Merging two leads that each had an open automatic follow-up failed on a unique index before this change. One follow-up is now kept, at the earlier time.
