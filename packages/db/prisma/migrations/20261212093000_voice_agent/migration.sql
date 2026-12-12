-- CreateEnum
CREATE TYPE "CallDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "CallOutcome" AS ENUM ('ANSWERED', 'VOICEMAIL', 'BUSY', 'NO_ANSWER', 'FAILED', 'UNKNOWN');

-- AlterEnum
ALTER TYPE "ActivityType" ADD VALUE 'AI_CALL';

-- AlterEnum
ALTER TYPE "IntakeKind" ADD VALUE 'VOICE_AGENT';

-- AlterTable
ALTER TABLE "intake_sources" ADD COLUMN     "voice_agent_id" TEXT;

-- CreateTable
CREATE TABLE "calls" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "lead_id" UUID,
    "provider" TEXT NOT NULL,
    "provider_call_id" TEXT NOT NULL,
    "direction" "CallDirection" NOT NULL,
    "outcome" "CallOutcome" NOT NULL,
    "customer_number" TEXT NOT NULL,
    "agent_number" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "duration_seconds" INTEGER NOT NULL DEFAULT 0,
    "summary" TEXT,
    "requirements" TEXT,
    "intent" TEXT,
    "follow_up_recommendation" TEXT,
    "next_action" TEXT,
    "escalation_requested" BOOLEAN NOT NULL DEFAULT false,
    "collected" JSONB,
    "transcript" JSONB,
    "origin" "DataOrigin" NOT NULL DEFAULT 'AI_SUGGESTED',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "calls_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "calls_organization_id_contact_id_started_at_idx" ON "calls"("organization_id", "contact_id", "started_at");

-- CreateIndex
CREATE INDEX "calls_organization_id_lead_id_started_at_idx" ON "calls"("organization_id", "lead_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "calls_organization_id_source_id_provider_call_id_key" ON "calls"("organization_id", "source_id", "provider_call_id");

-- CreateIndex
CREATE UNIQUE INDEX "intake_sources_voice_agent_id_key" ON "intake_sources"("voice_agent_id");

-- AddForeignKey
ALTER TABLE "calls" ADD CONSTRAINT "calls_organization_id_source_id_fkey" FOREIGN KEY ("organization_id", "source_id") REFERENCES "intake_sources"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calls" ADD CONSTRAINT "calls_organization_id_contact_id_fkey" FOREIGN KEY ("organization_id", "contact_id") REFERENCES "contacts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calls" ADD CONSTRAINT "calls_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Sanity checks.
ALTER TABLE "calls" ADD CONSTRAINT "calls_duration_not_negative" CHECK (duration_seconds >= 0);
ALTER TABLE "intake_sources" ADD CONSTRAINT "intake_sources_voice_agent_id_format" CHECK (voice_agent_id IS NULL OR voice_agent_id ~ '^[A-Za-z0-9_-]{1,100}$');

-- Row-level security (see ADR 0004).
ALTER TABLE "calls" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "calls" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "calls" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- The voice agent's webhook names an agent id, not an organization. This turns it into the one source
-- that holds that agent (unique across the platform), and nothing else (ADR 0015).
CREATE FUNCTION intake_source_for_voice_agent(p_agent_id text) RETURNS TABLE (organization_id uuid, source_id uuid, active boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT s.organization_id, s.id, s.active FROM intake_sources s
    WHERE s.voice_agent_id = p_agent_id AND s.kind::text = 'VOICE_AGENT';
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION intake_source_for_voice_agent(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Call records are kept: no DELETE.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON calls TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION intake_source_for_voice_agent(text) TO reos_app';
  END IF;
END $$;
