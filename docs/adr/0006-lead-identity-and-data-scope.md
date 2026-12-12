# ADR 0006: Lead identity by phone number, and data scope for leads

Status: accepted (Milestone 1.3)

## Context

The same buyer often inquires several times, through different portals and ads. The project rules say not to create duplicate customer profiles and to keep each inquiry's source and campaign. Sales roles must see only the leads within their data scope.

## Decision

1. **A contact is identified by phone number, normalised to E.164** with `libphonenumber-js` (MIT, no network calls). The default region for numbers typed without a country code is `DEFAULT_PHONE_REGION` (default `IN`). `contacts` has a unique `(organization_id, phone)` key.
2. **A new inquiry from a known number** reuses the contact. If that contact already has an open lead for the same project (or both have no project), no lead is created: a `REPEAT_INQUIRY` activity with the new source and campaign is added to the open lead, and the API answers `409 DUPLICATE_LEAD`. The response includes the existing lead's id only if the caller may see it. Inquiries about a different project become new leads on the same contact.
3. **Source and campaign are fixed at creation.** Later inquiries are recorded on the timeline, so first-touch and every later touch survive.
4. **Data scope is applied in the lead service** (`lead-scope.ts`), on top of tenant RLS:
   - OWN: leads the member owns.
   - TEAM: leads owned by anyone in a team the member belongs to or manages.
   - BRANCH: leads owned by members of the member's branch.
   - COMPANY: leads owned by members of the member's company, plus leads for that company's projects.
   - ORGANIZATION: all leads.

   A member whose role has BRANCH or COMPANY scope but who has no branch falls back to OWN. Leads outside scope return 404.
5. **Pipeline stages from "Booking initiated" onward are system-controlled.** Staff cannot move leads into or out of them by hand; only the booking, agreement and payment modules (Phase 4) will.

## Consequences

- Fuzzy matching (same person, different number) and merging are not covered yet; see known issues.
- Members need a branch set for branch and company scope to work as intended.
