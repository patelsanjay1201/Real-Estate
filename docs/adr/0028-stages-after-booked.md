# ADR 0028: Stages after Booked (agreement, payment pending, closed won)

Date: 19 Dec 2026. Status: accepted (fix list F-02, review G-20 and G-50), rules to be confirmed by the owner.

## Context

The default pipeline has five stages after Booked: Agreement pending, Agreement completed, Payment pending, Closed won (and Cancelled). They are system-controlled so nobody can mark a deal won by hand, but nothing ever set them, so no lead could be won and win reports stayed empty. The agreement for sale was only an onboarding checklist step with no effect on the lead.

## Decision

- **Agreement record on the booking.** A confirmed booking carries its agreement for sale: sent to the customer (date and who), signing recorded (date on the agreement, optional registration or document number, who recorded it) and signing confirmed by a second person. A checker can send a recorded signing back with a reason. Every step writes a timeline entry and an audit record in the same transaction.
- **Maker-checker for signing.** Approving agreements is listed as a sensitive action, so a recorded signing counts only after someone with `booking:approve`, other than the recorder, confirms it. Sending the draft needs no second person.
- **Permission.** New `agreement:manage` (send, record signing) for Org Owner, Org Admin, Sales Head, Sales Manager and CRM / Post-sales. Confirming or sending back uses the existing `booking:approve`.
- **Stage rules,** computed by one pure function (`dealStageFor`) and applied in the same transaction as each change that can move a deal (agreement sent, signing confirmed, payment plan approved, payment confirmed):
  - Booked: a confirmed booking, agreement not sent.
  - Agreement pending: sent, signing not confirmed.
  - Agreement completed: signing confirmed, no approved payment plan yet.
  - Payment pending: signing confirmed, approved plan, and an installment due today or earlier (organization's timezone) is not fully paid.
  - Closed won: signing confirmed, approved plan, and everything due so far is paid.
  - With two confirmed bookings on one lead, the least advanced decides.
- **Won stays won.** Later installments are followed on the Payments page; only an approved cancellation moves a won lead (to Cancelled, as before).

## Consequences

- A lead moves to Payment pending only when one of the listed events happens. An installment that becomes due while the lead sits in Agreement completed does not move it by itself until the next event (safe: it never shows won while money is overdue at the moment of the change).
- "Closed won" means a confirmed signed agreement with payments up to date, not the full price paid. If the owner prefers "won at booking" or "won when fully paid", only `dealStageFor` changes.
- The onboarding step "Agreement for sale shared" stays a checklist item; it does not set the agreement record.
