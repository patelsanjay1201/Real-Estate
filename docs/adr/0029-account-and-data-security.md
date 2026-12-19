# ADR 0029: Password reset, two-step sign-in, contact masking and virus scanning

Date: 2026-12-19. Status: accepted (defaults to be confirmed by the owner).

## Context

The gap review (G-01, G-02, G-07, G-47) found four critical differences between the design (sections 4, 7 and 11) and the app: no password reset, no MFA, no masking of customer phone numbers and emails, and no virus scan of uploaded files.

## Decision

### Password reset (G-02)

- `POST /auth/password/forgot` always answers 202 with no body, and the email is sent without waiting, so the reply does not reveal which emails have accounts. Only accounts that have set a password and still have an active membership get a link.
- The link carries a random token (only its SHA-256 is stored), works once, and expires after 30 minutes. A new request makes earlier links stop working. At most 3 links per account per hour.
- `POST /auth/password/reset` sets the new password (12 characters or more, as for invitations), clears the lockout, ends every session of the account, and emails a "your password was changed" notice. Both steps are audited (`auth.password_reset_requested`, `auth.password_reset`).
- MFA still applies after a reset, so a stolen mailbox alone does not open an account that has MFA.

### Two-step sign-in, TOTP (G-01)

- Authenticator-app codes (RFC 6238: SHA-1, 6 digits, 30 seconds, one step of clock drift). The algorithm is about 40 lines on Node's `crypto` and tested against the RFC vectors, so no new API dependency. The web app adds `qrcode` to draw the setup QR code in the browser (the secret never goes to a third-party QR service).
- Secrets are sealed with `SECRETS_KEY` (AES-256-GCM, bound to the user, the same `SecretBox` as Page tokens). Each code is accepted once: the last accepted time step is stored and checked atomically.
- Ten recovery codes (stored as SHA-256 hashes) are shown once. Each signs in once.
- Sign-in becomes two steps for accounts with MFA: the password step returns a 5-minute challenge token (`aud: reos-mfa`, so it is useless as an access token, and tied to the password hash, so a reset ends it). `POST /auth/mfa/verify` takes the challenge and a code. Wrong codes count towards the same lockout as wrong passwords, and the counter is cleared only after the code is right, so a known password does not allow endless guessing.
- Required for the system roles in `MFA_REQUIRED_ROLES` (default `org_owner,org_admin,finance`, as in section 11). Until such a member turns MFA on, the API answers 403 `MFA_ENROLLMENT_REQUIRED` everywhere except their profile, the MFA routes and switching organization; the web app sends them to Account security. They cannot turn MFA off while the role requires it.
- MFA needs `SECRETS_KEY`. Without it MFA cannot be set up and the requirement is not enforced (a warning is logged); in production the API refuses to start with a requirement and no key.
- No organization admin can clear someone's MFA, because one person's MFA covers all their organizations. A platform operator does it after checking identity (known issue).

### Phone and email masking (G-07)

- New permission `customer:pii:read`. Every system role holds it except Marketing Manager (section 4: "customer phone and email masked"). Custom roles that existed before keep full access (the migration grants it), so nobody loses access by surprise; admins can remove it.
- Without it, response mappers mask: `+91*******678` (country code and last three digits, so people can still tell leads apart) and `r***@gmail.com`. Covered: lead detail, list, board, duplicates, merge and update responses, the contact, tasks, call records, and the text of rejected lead-alert emails in the intake log.
- A masked member cannot change a phone number or email (they would write back the masked value).
- Filters and duplicate checks still use real values, so a masked member can still search by a full number.

### Virus scan of uploads (G-47)

- A scanner port, `MALWARE_SCAN_PROVIDER`: `none` (default, nothing scanned, files labelled "Not virus-scanned") and `clamav` (the free, self-hosted ClamAV daemon, over TCP with the INSTREAM command; no files on disk, no new dependency).
- With a scanner, every upload is scanned before anything is stored. Infected files are refused (422 `FILE_INFECTED`), never stored, and the attempt is audited (`document.malware_blocked`, with the signature). If the scanner does not answer, the upload is refused (503 `VIRUS_SCAN_UNAVAILABLE`): fail closed.
- There is no INFECTED document state, because infected files are never kept. Documents record `scanStatus` (CLEAN or NOT_SCANNED), when and with what.
- ClamAV runs in Docker Compose only with `--profile scan`, because it needs about 1 GB of memory.

## Consequences

- Demo and development setups that set `SECRETS_KEY` now ask Owner, Admin and Finance accounts to set up an authenticator app at their next sign-in. Set `MFA_REQUIRED_ROLES=` (empty) to keep MFA optional there.
- Production needs `SECRETS_KEY` and ClamAV before a real tenant goes live.
- Masking is not yet applied to booking, site-visit, payment and onboarding lists, or to free text (known issues).
