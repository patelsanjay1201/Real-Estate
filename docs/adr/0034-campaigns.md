# ADR 0034: Campaign records and attribution

Date: 20 Dec 2026. Status: accepted (Marketing M1).

## Context

Leads carry campaign text typed or sent by each source, so the same campaign shows up under several spellings, and reports cannot tell two companies' "Diwali Offer" apart. Lead touches (ADR 0033) record every inquiry with its UTM tags and ad ids but had no campaign to point to. M1 adds campaign records, links each touch to one, and reports results per campaign under first, last and assisted touch. Ad platform APIs are not connected (free first, ADR 0005), so ad ids are typed in by hand.

## Decision

- **Tables.** `campaigns` (unique code and unique name per company, both per organization), `campaign_external_refs` (platform, level and id, unique per organization, so one ad id belongs to one campaign), `campaign_channels` and `campaign_objectives` (per-organization lists, keyed, switched off rather than deleted), and `marketing_settings` (matching order and name matching). All have `organization_id`, forced row-level security and column-level grants; campaigns have no DELETE grant, only archive. `lead_touches.campaign_id` becomes a composite foreign key with `campaign_match`, and a trigger refuses changing a touch's campaign once set. `intake_sources.campaign_id` lets a lead source carry a campaign.
- **Codes.** Upper case letters, digits and single dashes, 2 to 40 characters, enforced by a database check. Spaces and underscores in UTM tags are read as dashes. A code is made from the name when not given, with a numeric suffix when taken. The code and company cannot change after the campaign leaves Draft.
- **Statuses.** Draft, Scheduled, Active, Paused, Completed, Archived (plus Waiting for approval, Approved and Rejected, kept for M2 budget approval). Scheduling needs a start date after today; starting needs an end date that has not passed. Anything but an active campaign can be archived (pause or complete it first); archived and completed campaigns are final. Scheduled campaigns are not started automatically in M1; someone presses Start.
- **Matching** runs in `recordTouch`, in the lead entry transaction, under the lead row lock. A campaign picked by a person (manual entry) always wins. Otherwise the organization's order, by default: ad id (most specific level first: ad, ad set, campaign, lead form), UTM campaign equal to a code, the lead source's campaign, then the campaign name (off by default; the lead's project picks the company when names repeat). Campaigns of any status match, so a late lead from a paused campaign still counts. The step that matched is stored. Adding ad ids later does not re-attribute past leads.
- **Results** come from touches, counting merged leads under their survivor. First and last touch use the earliest and latest touch; assisted counts any touch before the lead's first decided booking (or any touch when there is none). Figures: leads, qualified, completed site visits, confirmed bookings and agreed value, cancelled bookings, collections (confirmed payments less paid refunds). Every figure follows the member's lead data scope. Results and the backfill comparison need `marketing_reports:read` as well as `campaign:read`.
- **Permissions.** `campaign:read`, `campaign:manage`, `marketing_reports:read`. New system role Marketing Executive: own scope, may create and edit only their own draft campaigns, cannot change statuses, sees masked contact details. Settings and lists need `campaign:manage` with organization or company scope. Campaigns themselves follow a campaign scope: organization, the member's company, team owners, or own.
- **Backfill.** `pnpm --filter @reos/api backfill:campaigns -- --org <slug>` makes one imported campaign per company and exact campaign text on existing touches, links those touches (`IMPORTED`), and is audited and safe to run again. `GET /marketing/backfill-report` compares the old per-name lead counts with the new first-touch counts; the Analytics campaign table switches only after they agree (M2).

## Consequences

- Reports by campaign are exact from M1 on; older leads depend on the backfill.
- Campaign text on leads stays as it was; it is never rewritten.
- Typed ad ids can be wrong. A wrong id matches nothing or the wrong campaign until fixed, and fixing it does not move past leads.
- The results query loads the scoped lead ids in memory; fine for tens of thousands of leads per campaign.
