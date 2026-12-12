# 0011. Portal leads from lead-alert emails

Status: accepted (Milestone 2.6)

## Context

99acres, MagicBricks, Housing.com and NoBroker email every new inquiry to the advertiser's registered address. API or push delivery exists only on some paid plans, and the owner does not want paid keys during the build. Scraping portal dashboards is not allowed. The portals do not publish their alert templates and change them without notice.

## Decision

- A new lead source kind, `EMAIL`. Its key is 40 lowercase hex characters (160 bits), because it goes into an email address, where letter case is not reliably kept.
- One mailbox for the whole platform, chosen by `INBOUND_EMAIL_PROVIDER` (`none` by default, or `imap`: any IMAP mailbox, such as a free Gmail or Zoho account with an app password). Each source's address is the mailbox address with `+<key>` before the @ (plus addressing), so the key, and through it the organization, is found from the delivery headers or To/Cc. No organization's data is read with another's: the key lookup is the same security-definer function as website forms, and everything after it runs in that tenant's context with row-level security.
- A BullMQ job scheduler checks the mailbox once a minute (same pattern as the SLA sweep, switched by `JOBS_ENABLED`). An email is marked read only after it has been handled; one that fails is left unread and retried, and set aside with an error log after 5 failed attempts.
- The same email is handled once: the Message-ID (or a hash of the email when it has none) is the intake's `externalRef`, which is unique per source.
- Fields are read only from labelled values ("Mobile: …", a table cell "Name" followed by its value) under a list of common label names. Unlabelled numbers and addresses are never used, because alerts also carry the portal's own helpline numbers and addresses. If the name or phone cannot be found, the email is logged as rejected with its text, so a person can see it and enter the lead by hand.
- Optional allowed senders per source (full address or @domain). The alert's From header can be forged, so the address itself is the real secret; the sender list is a second filter.
- Leads from alerts allow a call back but no WhatsApp, SMS or email marketing: an alert says the person asked about a listing, not that they agreed to messages.
- Emails that match no active email source are ignored and nothing is stored, because no organization is known; only the Message-ID is logged.

## Consequences

- Works with free accounts and no portal API. Switching to a portal API later is another adapter on the same lead entry path.
- Template changes on a portal can stop leads being read; they then appear as rejected in the source's log rather than being lost silently.
- The platform operator holds the mailbox credentials (environment variable); organizations never enter mailbox passwords.
