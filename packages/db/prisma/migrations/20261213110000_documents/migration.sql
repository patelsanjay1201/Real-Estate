-- CreateEnum
CREATE TYPE "DocumentCategory" AS ENUM ('ID_PROOF', 'ADDRESS_PROOF', 'PAN', 'PHOTO', 'BOOKING_FORM', 'AGREEMENT', 'PAYMENT_PROOF', 'LOAN', 'OTHER');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('UPLOADED', 'VERIFIED', 'REJECTED', 'ARCHIVED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE 'DOCUMENT_UPLOADED';
ALTER TYPE "ActivityType" ADD VALUE 'DOCUMENT_VERIFIED';
ALTER TYPE "ActivityType" ADD VALUE 'DOCUMENT_REJECTED';

-- CreateTable
CREATE TABLE "documents" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "booking_id" UUID,
    "onboarding_step_id" UUID,
    "category" "DocumentCategory" NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "storage_provider" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "note" TEXT,
    "status" "DocumentStatus" NOT NULL DEFAULT 'UPLOADED',
    "uploaded_by_id" UUID NOT NULL,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "rejection_reason" TEXT,
    "archived_at" TIMESTAMPTZ(3),
    "archive_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "documents_organization_id_lead_id_created_at_idx" ON "documents"("organization_id", "lead_id", "created_at");

-- CreateIndex
CREATE INDEX "documents_organization_id_onboarding_step_id_idx" ON "documents"("organization_id", "onboarding_step_id");

-- CreateIndex
CREATE INDEX "documents_organization_id_status_idx" ON "documents"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "documents_organization_id_id_key" ON "documents"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "documents_organization_id_storage_key_key" ON "documents"("organization_id", "storage_key");

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_organization_id_booking_id_fkey" FOREIGN KEY ("organization_id", "booking_id") REFERENCES "bookings"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_organization_id_onboarding_step_id_fkey" FOREIGN KEY ("organization_id", "onboarding_step_id") REFERENCES "onboarding_steps"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_organization_id_uploaded_by_id_fkey" FOREIGN KEY ("organization_id", "uploaded_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_organization_id_reviewed_by_id_fkey" FOREIGN KEY ("organization_id", "reviewed_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Business rules the database enforces.
ALTER TABLE "documents"
  ADD CONSTRAINT documents_size CHECK (size_bytes > 0),
  ADD CONSTRAINT documents_sha256 CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT documents_file_name CHECK (length(file_name) BETWEEN 1 AND 200),
  -- A reviewed document records who reviewed it; nobody verifies or rejects their own upload.
  ADD CONSTRAINT documents_reviewed CHECK ((status IN ('VERIFIED', 'REJECTED')) = (reviewed_by_id IS NOT NULL AND reviewed_at IS NOT NULL) OR status = 'ARCHIVED'),
  ADD CONSTRAINT documents_reviewer_not_uploader CHECK (reviewed_by_id IS NULL OR reviewed_by_id <> uploaded_by_id),
  ADD CONSTRAINT documents_rejected_reason CHECK (status <> 'REJECTED' OR rejection_reason IS NOT NULL),
  ADD CONSTRAINT documents_archived CHECK ((status = 'ARCHIVED') = (archived_at IS NOT NULL AND archive_reason IS NOT NULL));

ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "documents" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Documents are archived, never deleted: the row is the audit trail of the file.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON documents TO reos_app';
  END IF;
END $$;
