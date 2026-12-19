# ADR 0010: Finding and merging duplicate leads

Status: accepted (Milestone 2.5)

## Context

A phone number identifies a person when a lead comes in (ADR 0006), so the same number never makes a second contact. Duplicates still slip through when one person uses two numbers, or a number is mistyped. The project rules say: detect duplicates, merge leads, do not create duplicate customer profiles unnecessarily, and preserve the original source and campaign attribution when merging. The lead timeline is append-only at the database level, so history cannot be moved from one lead to another.

## Decision

1. **Suggestions, not automatic merges.** `GET /leads/:id/duplicates` lists open leads in the caller's data scope that look like the same person: the same email (case-insensitive), a shared number (either one's phone or second phone), or the same name (spacing and case ignored) together with the same project or city. A name alone is never enough. A person decides; nothing merges by itself.
2. **What a merge does** (`POST /leads/:id/merge`; this lead survives):
   - The survivor keeps its own source, campaign, stage and values. It only fills what it lacks: project, budget, bedrooms, unit type, score. Both sets of requirements are kept.
   - Owner (amended for fix F-08): the person merging picks either lead's owner. By default it is the active owner of the lead that came in first, so whoever was already working the person keeps them. A change of owner is written to the timeline (`ASSIGNED`) and emits `lead.assigned`; the survivor's open tasks and scheduled visits for the old owner move to the new one.
   - The other lead is moved to Cancelled, closed and marked `merged_into_id`. Its own source and campaign stay on it, so attribution survives. Earlier merges into it are repointed.
   - The survivor's timeline shows its own entries plus those of every lead merged into it (each tagged with its lead id), plus a `MERGED` entry summarising the other lead's source, campaign, number and owner.
   - The other lead's open tasks move to the survivor; tasks of its owner go to the survivor's owner.
   - The survivor's contact takes the other number as its second number and fills a missing email or city. Do-not-disturb from either side is kept. Opt-ins are per number and are not copied. If the other contact has no other unmerged leads, it is marked `merged_into_id`, and later inquiries from that number go to the survivor's contact.
   - If the other lead was already answered, the survivor's response SLA counts as answered.
   - Audited as `lead.merged`.
3. **Refusals:** the same lead; a closed or already-merged lead; leads for two different projects, which are separate interests and stay as two leads; a stale `If-Match` version.
4. **Concurrency.** Both rows are locked in id order, so two opposite merges cannot deadlock, and only one of them succeeds.
5. **Permission.** `lead:merge`: Owner, Admin, Sales Head and Sales Manager, with both leads inside their data scope. It is not treated as a maker-checker action, because nothing is deleted and every merge is audited.

## Consequences

- Merged leads disappear from lists and boards but remain readable at their own address, with a link to the survivor.
- Undo is not offered. The merged lead and its data are intact, so an unmerge can be added later if it is needed.
