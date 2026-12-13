# ADR 0019: Bookings reserve the unit and need a second person's approval

Date: 2026-12-13. Status: accepted (defaults to be confirmed by the owner).

## Context

A booking is the most sensitive step in the sales flow so far: it takes a unit off the market at an agreed price. The project rules say bookings and prices are sensitive operations that need explicit approval, and that double booking must be impossible, not just unlikely.

## Decision

- A `bookings` table (tenant-owned, FORCE RLS, composite keys to the lead, unit, project and members; no DELETE grant). Status is PENDING_APPROVAL, CONFIRMED, REJECTED, WITHDRAWN or CANCELLED. Each organization numbers bookings BK-1, BK-2 and so on, with the organization row locked while numbering.
- **No double booking.** A partial unique index allows only one PENDING_APPROVAL or CONFIRMED booking per unit. Requests lock the lead, then the unit, then the booking, and the unit status moves in the same transaction. A test fires 10 simultaneous requests at one unit and exactly one succeeds.
- **The unit is RESERVED while the booking waits** (a new unit status). Approval makes it BOOKED. Rejection, withdrawal and an approved cancellation make it AVAILABLE again. Reserved and booked units cannot be held, blocked or repriced.
- **Maker-checker.** Approving or rejecting needs `booking:approve`, and the approver must not be the requester. The database enforces the same rule (a CHECK that the decider is not the requester), so no code path can skip it. Cancelling a confirmed booking is a request plus a second person's approval, checked the same way.
- **Prices.** The list price is copied from the unit's approved price at request time. A unit without an approved price cannot be booked. The agreed price can be lower (a discount) but not higher. Money is integer minor units plus a currency code.
- **A hold converts.** If the requester holds the unit, the hold becomes CONVERTED. A unit held by someone else cannot be booked until the hold ends.
- **Pipeline.** Requesting moves the lead to "Booking initiated" and remembers the earlier stage. Approval moves it to "Booked". If every booking on the lead is rejected or withdrawn, it goes back to the earlier stage (or "Negotiation" when there was none). An approved cancellation with no other active booking closes the lead as "Cancelled" and cancels its open tasks. Leads with an active booking cannot be merged away.
- **Who sees bookings.** Anyone who can see the lead, plus the requester. Finance and CRM / post-sales roles can read bookings.
- Every change writes a timeline entry and an audit record in the same transaction.

## Consequences

- Defaults the owner should confirm: approval by a second person for every booking (no amount limit yet); no booking above the list price; the unit reserved while waiting; cancellation by request and second-person approval; a rejected booking returning the lead to its earlier stage; Finance and CRM read access.
- Not built yet (tracked in known issues): approval limits by discount size, notifying Finance, payment of a booking amount (Milestone 4.5), and agreement documents (Milestone 4.4).
