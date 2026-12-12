-- AlterEnum
ALTER TYPE "ActivityType" ADD VALUE 'SLA_ESCALATED';

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "responded_at" TIMESTAMPTZ(3),
ADD COLUMN     "response_due_at" TIMESTAMPTZ(3),
ADD COLUMN     "sla_level" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sla_next_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "sla_auto_reassign" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sla_escalate_minutes" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "sla_response_minutes" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "workday_end_minute" INTEGER NOT NULL DEFAULT 1200,
ADD COLUMN     "workday_start_minute" INTEGER NOT NULL DEFAULT 540;

-- CreateIndex
CREATE INDEX "leads_sla_next_at_idx" ON "leads"("sla_next_at");

-- Sanity checks that hold whatever the application does.
ALTER TABLE "leads" ADD CONSTRAINT "leads_sla_level" CHECK (sla_level BETWEEN 0 AND 3);
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_sla_minutes" CHECK (sla_response_minutes BETWEEN 0 AND 10080 AND sla_escalate_minutes BETWEEN 5 AND 10080);
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_workday" CHECK (workday_start_minute >= 0 AND workday_end_minute <= 1440 AND workday_start_minute < workday_end_minute);

-- The SLA sweep runs for every organization but has no tenant of its own. This function is the one
-- way it learns which organizations have leads due: it returns organization ids only, never lead data
-- (ADR 0009). Each organization's leads are then handled in a normal tenant transaction.
CREATE FUNCTION organizations_with_sla_due(p_now timestamptz) RETURNS TABLE (organization_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT DISTINCT l.organization_id FROM leads l WHERE l.sla_next_at <= p_now;
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION organizations_with_sla_due(timestamptz) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION organizations_with_sla_due(timestamptz) TO reos_app';
  END IF;
END $$;
