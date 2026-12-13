-- CreateEnum
CREATE TYPE "SiteVisitStatus" AS ENUM ('SCHEDULED', 'COMPLETED', 'NO_SHOW', 'CANCELLED');

-- CreateEnum
CREATE TYPE "VisitInterest" AS ENUM ('HOT', 'WARM', 'COLD', 'NOT_INTERESTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE 'SITE_VISIT_SCHEDULED';
ALTER TYPE "ActivityType" ADD VALUE 'SITE_VISIT_RESCHEDULED';
ALTER TYPE "ActivityType" ADD VALUE 'SITE_VISIT_COMPLETED';
ALTER TYPE "ActivityType" ADD VALUE 'SITE_VISIT_NO_SHOW';
ALTER TYPE "ActivityType" ADD VALUE 'SITE_VISIT_CANCELLED';

-- CreateTable
CREATE TABLE "site_visits" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "host_id" UUID NOT NULL,
    "task_id" UUID,
    "status" "SiteVisitStatus" NOT NULL DEFAULT 'SCHEDULED',
    "scheduled_at" TIMESTAMPTZ(3) NOT NULL,
    "duration_minutes" INTEGER NOT NULL DEFAULT 60,
    "notes" TEXT,
    "reschedule_count" INTEGER NOT NULL DEFAULT 0,
    "interest" "VisitInterest",
    "feedback" TEXT,
    "next_step" TEXT,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by_id" UUID,
    "close_reason" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "site_visits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "site_visits_organization_id_scheduled_at_idx" ON "site_visits"("organization_id", "scheduled_at");

-- CreateIndex
CREATE INDEX "site_visits_organization_id_lead_id_idx" ON "site_visits"("organization_id", "lead_id");

-- CreateIndex
CREATE INDEX "site_visits_organization_id_host_id_status_scheduled_at_idx" ON "site_visits"("organization_id", "host_id", "status", "scheduled_at");

-- CreateIndex
CREATE UNIQUE INDEX "site_visits_organization_id_id_key" ON "site_visits"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "site_visits_organization_id_task_id_key" ON "site_visits"("organization_id", "task_id");

-- AddForeignKey
ALTER TABLE "site_visits" ADD CONSTRAINT "site_visits_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "site_visits" ADD CONSTRAINT "site_visits_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "site_visits" ADD CONSTRAINT "site_visits_organization_id_host_id_fkey" FOREIGN KEY ("organization_id", "host_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "site_visits" ADD CONSTRAINT "site_visits_organization_id_task_id_fkey" FOREIGN KEY ("organization_id", "task_id") REFERENCES "tasks"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Milestone 4.1 rules the database itself enforces.
ALTER TABLE "site_visits" ADD CONSTRAINT "site_visits_duration" CHECK (duration_minutes BETWEEN 15 AND 480);
ALTER TABLE "site_visits" ADD CONSTRAINT "site_visits_reschedules" CHECK (reschedule_count >= 0);
-- A completed visit has its outcome; only open visits lack a closing time.
ALTER TABLE "site_visits" ADD CONSTRAINT "site_visits_completed_has_outcome" CHECK (status <> 'COMPLETED' OR (interest IS NOT NULL AND feedback IS NOT NULL));
ALTER TABLE "site_visits" ADD CONSTRAINT "site_visits_closed" CHECK ((status = 'SCHEDULED') = (closed_at IS NULL));

-- Row-level security (see ADR 0004).
ALTER TABLE "site_visits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "site_visits" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "site_visits" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Visits are cancelled, never deleted: no DELETE.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON site_visits TO reos_app';
  END IF;
END $$;
