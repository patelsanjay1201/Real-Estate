# ADR 0022: Payment plans, payments and refunds

Date: 13 Dec 2026. Status: accepted (Milestone 4.5).

## Context

After a booking is confirmed the developer collects the agreed price in installments, records each amount received, and refunds money when a booking is cancelled. Money records are sensitive: the project rules require maker-checker approval for financial records and refunds, integer minor units, and transaction-safe changes.

## Decision

- **One payment plan per confirmed booking**, made of 1 to 60 installments (name, due date, amount). The installments must add up exactly to the booking's agreed price. A plan is drafted, sent for approval, and approved by someone other than the person who sent it. Sent-back plans return to draft with a reason. Once sent, a database trigger refuses any change to its installments.
- **Payments are recorded, then confirmed.** A recorded payment (amount, date received, method, reference) counts only when someone other than the recorder confirms it against the bank statement. Confirmation assigns the next receipt number for the organization (`RCPT-n`, unique per organization, taken under a row lock). A payment that did not arrive (a bounced cheque) is rejected with a reason and never counts. Dates in the future are refused in the organization's timezone. Confirmed payments can never exceed the agreed price.
- **Allocation is computed, not stored.** Confirmed money is applied to installments oldest due date first; each installment is Paid, Part paid, Due or Overdue (past its due date and not fully paid). Because nothing is stored, a later correction never leaves stale allocations.
- **Refunds are for cancelled bookings only**, up to the confirmed payments not already refunded or being refunded. Someone other than the requester approves; a person with approval rights then marks it paid with the bank reference.
- **Every money change locks the booking row** in the same transaction, so simultaneous confirmations or refund requests cannot overrun the totals. Database checks enforce: positive amounts, checker ≠ maker for plans, payments and refunds, a receipt exactly when confirmed, reasons on rejections, and a reference on paid refunds. Each change writes an audit record and, where the customer's story changes, a timeline entry.
- **Permissions:** `payment:read`, `payment:record`, `payment:approve`. Sales roles and CRM read and record; organization admins and Finance also approve.

## Consequences

- Finance works from the Payments page (payments to confirm, plans to approve, overdue installments, refunds) and the Bookings page; sales staff see the same money on the lead page.
- Taxes and charges (GST, stamp duty, registration, maintenance deposits) are not tracked yet: the plan covers the agreed price only.
- A confirmed payment cannot be reversed; a correction needs a new feature (reversal with approval) rather than an edit.
- No PDF receipts or demand letters yet; the receipt number is shown in the app.
