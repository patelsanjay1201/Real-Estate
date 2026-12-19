# ADR 0030: Two-step sign-in methods chosen per organization

Date: 2026-12-19. Status: accepted (defaults to be confirmed by the owner).

## Context

ADR 0029 added authenticator-app (TOTP) sign-in, required for the roles in `MFA_REQUIRED_ROLES`. The owner asked that each developer company choose its own methods: only email codes, email plus SMS, or email plus SMS plus an authenticator app, and that this be easy to switch.

## Decision

- Three methods, each on or off per organization (`organizations.mfa_methods`, at least one, enforced by a CHECK constraint): authenticator app (`totp`), email code (`email`) and SMS/WhatsApp code (`sms`). Default for every organization: authenticator app and email code. Recovery codes always work as a backup and are made when a person turns on their first method.
- Admins (`org:update`) choose the methods and the roles that must use one at `PATCH /organization/security` (Organization page, "Sign-in security"). Until an organization saves its own choice, the system roles in `MFA_REQUIRED_ROLES` are required, as before. Saving is audited (`organization.security_updated`). At least one chosen method must work on the server, so a requirement can never quietly fall away.
- People turn methods on themselves on Account security, proving each one first (an app code, or a code sent to the email or the phone number). The guard counts a person as set up when they have a method their organization allows.
- Turning a method off in the settings does not lower anyone to a password only: at sign-in a person is offered their methods that this organization allows, or, if none of those are allowed, all their working methods.
- Email and SMS codes: 6 digits, stored as SHA-256 hashes, 10 minutes, single use, 5 wrong tries per code, at least 30 seconds between sends and at most 5 per 15 minutes per account (enforced with a row lock, so parallel requests cannot pass the limits). Wrong codes also count towards the account lockout, as in ADR 0029. A send that fails returns 502 `MFA_CODE_NOT_SENT` and voids the code.
- SMS is a port (`SMS_PROVIDER`): `none` (default, shows "Not connected"), `log` (development only: the code goes to the server log and the reply says `delivered: false`), `twilio` (SMS) and `whatsapp` (a WhatsApp Business authentication template). Both paid adapters need the owner's own credentials in environment variables. Email codes use the existing mailer; in production they count as working only with `EMAIL_PROVIDER=smtp`.

## Consequences

- SMS and WhatsApp codes cost money per message and need a provider account (and, for WhatsApp, an approved authentication template). Nothing is sent until those are configured.
- Email codes are weaker than an authenticator app when the mailbox shares the password; organizations that want stronger sign-in can switch email codes off.
- Settings changes take effect at the next request: the guard reads the organization's settings with the membership.
