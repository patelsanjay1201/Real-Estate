-- CreateEnum
CREATE TYPE "MetaEventStatus" AS ENUM ('PENDING', 'DONE', 'IGNORED', 'FAILED');

-- AlterEnum
ALTER TYPE "IntakeKind" ADD VALUE 'META_LEAD_ADS';

-- AlterTable
ALTER TABLE "intake_sources" ADD COLUMN     "meta_form_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "meta_page_id" TEXT,
ADD COLUMN     "secret_ciphertext" TEXT,
ADD COLUMN     "secret_set_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "meta_lead_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "leadgen_id" TEXT NOT NULL,
    "page_id" TEXT NOT NULL,
    "form_id" TEXT,
    "ad_id" TEXT,
    "status" "MetaEventStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "intake_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "meta_lead_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "meta_lead_events_status_next_attempt_at_idx" ON "meta_lead_events"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "meta_lead_events_organization_id_source_id_created_at_idx" ON "meta_lead_events"("organization_id", "source_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "meta_lead_events_organization_id_source_id_leadgen_id_key" ON "meta_lead_events"("organization_id", "source_id", "leadgen_id");

-- CreateIndex
CREATE INDEX "intake_sources_meta_page_id_idx" ON "intake_sources"("meta_page_id");

-- AddForeignKey
ALTER TABLE "meta_lead_events" ADD CONSTRAINT "meta_lead_events_organization_id_source_id_fkey" FOREIGN KEY ("organization_id", "source_id") REFERENCES "intake_sources"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The intake log keeps no link back to the event table; this one points at the intake it produced.
ALTER TABLE "meta_lead_events" ADD CONSTRAINT "meta_lead_events_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "lead_intakes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "meta_lead_events" ADD CONSTRAINT "meta_lead_events_attempts_nonnegative" CHECK (attempts >= 0);
ALTER TABLE "intake_sources" ADD CONSTRAINT "intake_sources_secret_set_at_with_secret" CHECK ((secret_ciphertext IS NULL) = (secret_set_at IS NULL));

-- Row-level security (see ADR 0004).
ALTER TABLE "meta_lead_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "meta_lead_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "meta_lead_events" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- Meta's webhook names a Page, not an organization. This returns the active Meta sources for one Page id,
-- in any organization; each then reads the lead with its own Page token, so Meta decides who may read it (ADR 0013).
CREATE FUNCTION intake_sources_for_meta_page(p_page_id text) RETURNS TABLE (organization_id uuid, source_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT s.organization_id, s.id FROM intake_sources s
    WHERE s.meta_page_id = p_page_id AND s.kind::text = 'META_LEAD_ADS' AND s.active;
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION intake_sources_for_meta_page(text) FROM PUBLIC;

-- Which organizations have Meta leads waiting to be read (for the background job).
CREATE FUNCTION organizations_with_meta_due(p_now timestamptz) RETURNS TABLE (organization_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT DISTINCT e.organization_id FROM meta_lead_events e WHERE e.status = 'PENDING' AND e.next_attempt_at <= p_now;
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION organizations_with_meta_due(timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON meta_lead_events TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION intake_sources_for_meta_page(text) TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION organizations_with_meta_due(timestamptz) TO reos_app';
  END IF;
END $$;
