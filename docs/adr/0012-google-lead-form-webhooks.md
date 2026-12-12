# 0012. Google Ads lead forms through their webhook

Status: accepted (Milestone 2.7, first part)

## Context

Google Ads lead form assets can post each submission to a webhook URL, with a key the advertiser chooses (documented at developers.google.com/google-ads/webhook). It needs no API token, developer approval or paid plan. Google expects 200 with `{}`. It retries on a 5xx but not on a 4xx, and it may send the same lead more than once. "Send test data" posts leads marked `is_test`.

## Decision

- A new lead source kind, `GOOGLE_LEAD_FORM`. Its key is pasted into the form as the webhook key, and its URL is the shared `POST /api/v1/ingest/google-lead-forms`. The key is looked up by hash through the same security-definer function as website forms, so it picks the organization and source. Everything after the lookup runs in that tenant's context.
- The submission is handled in the request, not queued. It is one short transaction, the same as a website form, and Google retries a 5xx, so a database outage loses nothing. A queue is added with the Meta webhook, which must call Meta's API before it can make a lead.
- `lead_id` is the externalRef, so a lead delivered twice is kept once.
- Test data is logged with a new intake status, `TEST`, and never becomes a lead. That shows the connection works without putting sample people in the CRM.
- Columns: FULL_NAME (or FIRST_NAME and LAST_NAME), PHONE_NUMBER, EMAIL or WORK_EMAIL, and CITY fill the contact. Other questions are kept on the lead as "Question: answer" lines. A lead without a name or phone is refused with 422 (not retried) and logged as rejected.
- Consent: call back only, as for portal alerts (ADR 0011).
- Campaign: the source's campaign name. Google's campaign, ad group, creative, form id and gclid are kept in the lead's attribution. Turning ids into names needs the Google Ads API, so that comes with marketing analytics.

## Consequences

- Works on any Google Ads account at no cost, once the app has a public https address.
- Email-only forms are refused until leads can exist without a phone number.
