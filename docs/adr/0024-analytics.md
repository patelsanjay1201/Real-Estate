# ADR 0024: Sales and marketing analytics definitions

Date: 13 Dec 2026. Status: accepted (Milestone 5.1), defaults to be confirmed by the owner.

## Context

Owners and managers need one page that shows where leads come from, how fast the team responds, how far leads move, and what turns into bookings and money. The numbers must be computed from the same records the CRM shows, respect data scope, and never mix verified and unverified money.

## Decision

- **One endpoint, live queries.** `GET /api/v1/analytics/overview?from&to&projectId` with permission `analytics:read` (owner, org admin, sales head, sales manager, marketing manager). Dates are whole days in the organization's timezone; the period is at most 366 days. No separate reporting tables yet.
- **Lead cohort.** Funnel, source, campaign and response numbers count the leads *created in the period* and show how far those leads have got today. Merged leads are left out (their attribution lives on the surviving lead).
- **Contacted** means the lead has a first response time (`respondedAt`) or any logged interaction. **Qualified, visited, booked** follow the lead's furthest stage or the related visit and booking records.
- **Events in the period.** Bookings (approved or later cancelled), visits (by scheduled time) and collections are counted by when they happened, filtered by their own project.
- **First response** shows median and 90th percentile minutes, on time, late, missed (deadline passed with no response) and still waiting, from at most 20,000 leads per request.
- **Data scope applies.** A member with own-leads scope sees analytics for their leads only; organization roles see everything.
- **Money.** Bookings show agreed value and discounts (list minus agreed). Collections (confirmed payments and paid refunds only) appear only for members who also hold `payment:read`. Amounts are integer minor units sent as strings.

## Consequences

- Large organizations may need summary tables or a read replica later.
- There is no ad spend yet, so no cost per lead; it needs the ad platform connectors.
- Reports cannot be saved, scheduled or exported yet.
