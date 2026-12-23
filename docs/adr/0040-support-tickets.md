# ADR 0040: Customer support tickets

Date: 23 Dec 2026. Status: accepted for the build. The business rules marked "default" are safe defaults chosen during the build and still need the owner's confirmation.

## Context

After a booking, customers ask about payments, documents, construction, possession and repairs. Until now these questions arrived by phone and were lost. The customer portal (ADR 0023) was read-only.

## Decision

- **One ticket, one conversation.** A ticket belongs to a lead and its customer, optionally to one booking, and is numbered per organization (TK-1). Customers with portal access raise it under Help; staff raise it from the lead. The customer sees every ticket about them, including those raised by staff.
- **What the customer never sees:** internal notes and their files, staff names, the assignee, the priority and the deadlines. The portal has its own queries and response shapes, so nothing is filtered out in the browser.
- **Messages are append-only.** The app's database role can add them but not change or delete them. The audit log and events record that something happened, not what the customer wrote.
- **Categories (default):** Payment, Documents, Construction, Possession, Maintenance, Other.
- **Priorities (default):** Low, Normal, High, Urgent. A customer's request starts as Normal, and only staff change it.
- **Statuses:** New, In progress (from the first staff reply), Waiting on customer, Resolved, Closed.
- **Deadlines (default)** count the organization's working hours (ADR 0009), 11 hours a day unless changed:

| Priority | First answer | Resolved |
| --- | --- | --- |
| Urgent | 1 hour | 1 working day |
| High | 4 hours | 2 working days |
| Normal | 1 working day | 5 working days |
| Low | 2 working days | 10 working days |

  They are settings, and a change affects new tickets only. The time to resolve pauses while waiting on the customer. Changing the priority works the deadlines out again from when the ticket was raised. A ticket raised by staff has no first-answer deadline.
- **A missed deadline** is reported once, to the assignee and to members with `ticket:configure`.
- **Reopening (default):** a customer's reply within 7 days of the resolution reopens the ticket, restarts the time to resolve and clears the rating. After 7 days the ticket closes by itself. Staff can close a duplicate or a mistake at once with a reason; that is final.
- **Rating:** 1 to 5 with an optional comment, once per resolution.
- **Routing (default):** each category can have a person who gets new tickets. Without one the ticket is unassigned, and every member who can handle tickets and may see that lead is told.
- **Files:** up to 3 per message, with the storage, types, size limit and virus scan of customer documents (ADR 0021, 0029). A customer can have 20 open tickets at most.
- **Emails** tell a customer with active portal access that there is an answer, never what it says. The message records whether the email was accepted for delivery.
- **Merging leads** moves the tickets to the surviving lead and customer.

## Permissions

| Permission | Roles (default) |
| --- | --- |
| `ticket:read` | Owner, Org Admin, CRM/Post-sales, Sales Head, Sales Manager, Sales Executive, Finance |
| `ticket:manage` | Owner, Org Admin, CRM/Post-sales |
| `ticket:configure` | Owner, Org Admin |

A member sees the tickets of the leads in their data scope, and those assigned to them.

## Consequences

- Customer emails and portal sign-in need a connected email account; without one the ticket shows no "customer emailed" mark.
- A ticket can be assigned to someone outside the lead's scope. They then see that ticket, but not the lead.
- `ticket.created`, `ticket.sla_breached` and `ticket.resolved` are recorded as events, but are not workflow triggers yet.
- Inbound email and WhatsApp, canned replies, a knowledge base, AI drafts and a satisfaction report are left for later.
