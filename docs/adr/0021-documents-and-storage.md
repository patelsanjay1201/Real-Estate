# ADR 0021: Customer documents in switchable object storage, reviewed by a second person

Date: 2026-12-13. Status: accepted (defaults to be confirmed by the owner).

## Context

Onboarding needs KYC files, photographs, signed forms and agreements. These are private customer documents: they must never be public, must not leak across organizations, and the owner wants free, switchable services.

## Decision

- **A storage port** (`STORAGE_PROVIDER`) with three adapters: `none` (uploads refused with "not connected"), `local` (a folder on the API server, free, the default in `.env.example`) and `s3` (any S3-compatible store: AWS S3, Cloudflare R2 or a self-hosted S3-compatible server). One new dependency, `@aws-sdk/client-s3`, is the standard client for the S3 API.
- **Files pass through the API** in both directions. There are no public or presigned links, so every download is authorized by the lead's data scope and audited (`document.downloaded`). Downloads are always attachments with `no-store`, `nosniff` and a sandboxing CSP.
- **Only PDF, JPEG, PNG and WebP**, recognized from the file's first bytes (the name and the browser's type are ignored). The stored name is cleaned (no folders, control or quote characters) and given the real extension. The limit is `DOCUMENT_MAX_MB`, 15 MB by default. A SHA-256 checksum is recorded.
- **Keys are made by the app**: `<organization>/<lead>/<random id>`, never from user input. The local adapter refuses keys that leave its folder and never overwrites a file.
- **Record and file together**: the file is written inside the database transaction that creates its record, so a failed write leaves no record.
- **Review by someone else**: verifying or rejecting needs `document:verify`, and the reviewer cannot be the uploader (also a database check). A rejection needs a reason.
- **Archive, never delete**: archiving (with a reason) hides a document from the lead's list. The record and the file stay, and only reviewers can still download it.
- Documents belong to a lead, and can be linked to a booking and an onboarding step of that lead. The step then lists its files.
- Permissions: `document:read`, `document:upload` and `document:verify`. Sales staff upload. CRM executives, sales heads and managers, and admins also verify. Finance reads.

## Consequences

- Defaults to confirm: the allowed file types and the 15 MB limit; review by a second person; archive instead of delete; who may upload and verify.
- Not built yet (known issues): virus scanning, encryption at rest beyond the store's own, a retention policy, and moving files between storage providers.

**Update (13 Dec 2026):** the official MinIO image is no longer pulled from Docker Hub, so docker compose no longer runs an S3 server and CI tests the `s3` adapter against moto, an S3-compatible test server. The default stays the local folder; any S3-compatible store works with the same adapter.
