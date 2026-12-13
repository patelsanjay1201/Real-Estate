-- CreateEnum
CREATE TYPE "OnboardingStatus" AS ENUM ('IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "OnboardingStepStatus" AS ENUM ('PENDING', 'DONE', 'SKIPPED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE 'ONBOARDING_STARTED';
ALTER TYPE "ActivityType" ADD VALUE 'ONBOARDING_STEP_DONE';
ALTER TYPE "ActivityType" ADD VALUE 'ONBOARDING_COMPLETED';

-- CreateTable
CREATE TABLE "onboarding_step_templates" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "due_days" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "onboarding_step_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "onboarding_checklists" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "status" "OnboardingStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "onboarding_checklists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "onboarding_steps" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "checklist_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "required" BOOLEAN NOT NULL,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "OnboardingStepStatus" NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "done_by_id" UUID,
    "done_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "onboarding_steps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_step_templates_organization_id_id_key" ON "onboarding_step_templates"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_step_templates_organization_id_position_key" ON "onboarding_step_templates"("organization_id", "position");

-- CreateIndex
CREATE INDEX "onboarding_checklists_organization_id_status_idx" ON "onboarding_checklists"("organization_id", "status");

-- CreateIndex
CREATE INDEX "onboarding_checklists_organization_id_lead_id_idx" ON "onboarding_checklists"("organization_id", "lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_checklists_organization_id_id_key" ON "onboarding_checklists"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_checklists_organization_id_booking_id_key" ON "onboarding_checklists"("organization_id", "booking_id");

-- CreateIndex
CREATE INDEX "onboarding_steps_organization_id_status_due_at_idx" ON "onboarding_steps"("organization_id", "status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_steps_organization_id_id_key" ON "onboarding_steps"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_steps_organization_id_checklist_id_position_key" ON "onboarding_steps"("organization_id", "checklist_id", "position");

-- AddForeignKey
ALTER TABLE "onboarding_checklists" ADD CONSTRAINT "onboarding_checklists_organization_id_booking_id_fkey" FOREIGN KEY ("organization_id", "booking_id") REFERENCES "bookings"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "onboarding_checklists" ADD CONSTRAINT "onboarding_checklists_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "onboarding_steps" ADD CONSTRAINT "onboarding_steps_organization_id_checklist_id_fkey" FOREIGN KEY ("organization_id", "checklist_id") REFERENCES "onboarding_checklists"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "onboarding_steps" ADD CONSTRAINT "onboarding_steps_organization_id_done_by_id_fkey" FOREIGN KEY ("organization_id", "done_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Business rules the database enforces.
ALTER TABLE "onboarding_step_templates"
  ADD CONSTRAINT onboarding_step_templates_due_days CHECK (due_days BETWEEN 0 AND 365),
  ADD CONSTRAINT onboarding_step_templates_position CHECK (position >= 1),
  ADD CONSTRAINT onboarding_step_templates_name CHECK (length(btrim(name)) BETWEEN 2 AND 120);
ALTER TABLE "onboarding_checklists"
  ADD CONSTRAINT onboarding_checklists_completed_at CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL));
-- A required step is never skipped; a finished step records who finished it and when.
ALTER TABLE "onboarding_steps"
  ADD CONSTRAINT onboarding_steps_required_not_skipped CHECK (NOT (required AND status = 'SKIPPED')),
  ADD CONSTRAINT onboarding_steps_done_by CHECK ((status = 'PENDING') = (done_at IS NULL) AND (status = 'PENDING') = (done_by_id IS NULL)),
  ADD CONSTRAINT onboarding_steps_skip_reason CHECK (status <> 'SKIPPED' OR note IS NOT NULL);

ALTER TABLE "onboarding_step_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "onboarding_step_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "onboarding_step_templates" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "onboarding_checklists" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "onboarding_checklists" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "onboarding_checklists" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "onboarding_steps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "onboarding_steps" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "onboarding_steps" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Templates are replaced as a whole, so they can be deleted; checklists and their steps are kept.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON onboarding_step_templates TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON onboarding_checklists TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON onboarding_steps TO reos_app';
  END IF;
END $$;
