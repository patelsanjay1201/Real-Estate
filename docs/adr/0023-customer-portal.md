# ADR 0023: Customer portal sign-in and access

Date: 13 Dec 2026. Status: accepted (Milestone 4.6).

## Context

Customers with a booking want to follow their payment schedule, receipts, onboarding progress and documents without calling the sales team. Customers are not staff: they must never reach staff APIs, must see only their own records, and should not need a password the developer has to manage.

## Decision

- **Staff give access, per customer.** A member with `portal:manage` gives a lead's customer (the contact) portal access with an email address, only once the customer has a confirmed booking. One email belongs to one customer per organization. Access can be taken away, which ends every portal session at once, and given back later. Both are on the lead's timeline and in the audit log.
- **Sign-in by one-time email code, no passwords.** The customer enters the developer's code (the organization slug, in the link they are sent) and their email. If the address has access, a 6-digit code is emailed; the answer is the same either way, so the page never reveals who is a customer. A code is stored only as a hash, lasts 10 minutes, allows 5 tries (counted under a row lock), works once, and is replaced by a newer code. An account gets at most 5 codes an hour; request and verify are also rate-limited per address.
- **A separate token.** A successful sign-in starts a portal session (12 hours) and returns a token signed with a key derived from the staff secret and with its own audience (`reos-portal`). Staff tokens are refused by the portal and portal tokens by every staff endpoint. The portal guard checks on every request that the session is live and the access active.
- **Read-only, verified data only.** Customers see their confirmed and cancelled bookings; the approved payment plan with each installment's state; confirmed payments with receipt numbers (never recorded-but-unconfirmed ones, references or staff names); approved and paid refunds; onboarding step names, status and due dates (no staff notes); and the documents on their booked lead (not archived ones), which they can download. Every sign-in and download is audited with actor type CUSTOMER.
- **Routes** live under `/api/v1/portal/*` (the design named `/portal/v1`; keeping one API prefix means one proxy and one versioning rule). The organization is found from its slug by a `SECURITY DEFINER` function that returns only an active organization's id; everything else runs in normal tenant transactions under row-level security.

## Consequences

- Customers need email: with `EMAIL_PROVIDER=log` codes are only written to the server log (development). Production needs `smtp` (a free SMTP account works).
- Customers cannot upload documents or raise support tickets yet (later milestones).
- Onboarding step names are written for staff; organizations may want to word them for customers.
