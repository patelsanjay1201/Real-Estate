-- CreateEnum
CREATE TYPE "IntakeKind" AS ENUM ('WEB_FORM', 'API');

-- CreateEnum
CREATE TYPE "IntakeStatus" AS ENUM ('CREATED', 'REPEAT', 'REJECTED', 'SPAM');

-- CreateTable
CREATE TABLE "intake_sources" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "IntakeKind" NOT NULL,
    "channel" "LeadSource" NOT NULL,
    "project_id" UUID,
    "campaign" TEXT,
    "owner_id" UUID,
    "allowed_origins" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "redirect_url" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "key_hash" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "last_used_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "intake_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_intakes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "status" "IntakeStatus" NOT NULL,
    "external_ref" TEXT,
    "lead_id" UUID,
    "reason" TEXT,
    "payload" JSONB NOT NULL,
    "ip" TEXT,
    "origin" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_intakes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "intake_sources_key_hash_key" ON "intake_sources"("key_hash");

-- CreateIndex
CREATE UNIQUE INDEX "intake_sources_organization_id_id_key" ON "intake_sources"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "intake_sources_organization_id_name_key" ON "intake_sources"("organization_id", "name");

-- CreateIndex
CREATE INDEX "lead_intakes_organization_id_source_id_created_at_idx" ON "lead_intakes"("organization_id", "source_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "lead_intakes_organization_id_source_id_external_ref_key" ON "lead_intakes"("organization_id", "source_id", "external_ref");

-- AddForeignKey
ALTER TABLE "intake_sources" ADD CONSTRAINT "intake_sources_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "intake_sources" ADD CONSTRAINT "intake_sources_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "memberships"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_intakes" ADD CONSTRAINT "lead_intakes_organization_id_source_id_fkey" FOREIGN KEY ("organization_id", "source_id") REFERENCES "intake_sources"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_intakes" ADD CONSTRAINT "lead_intakes_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Sanity checks that hold whatever the application does.
ALTER TABLE "intake_sources" ADD CONSTRAINT "intake_sources_name_not_blank" CHECK (length(btrim(name)) > 0);
ALTER TABLE "intake_sources" ADD CONSTRAINT "intake_sources_key_hash_format" CHECK (key_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE "lead_intakes" ADD CONSTRAINT "lead_intakes_lead_when_accepted" CHECK ((status IN ('CREATED', 'REPEAT')) = (lead_id IS NOT NULL));

-- Row-level security (see ADR 0004).
ALTER TABLE "intake_sources" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "intake_sources" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "intake_sources" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "lead_intakes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lead_intakes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "lead_intakes" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- A capture request carries only a key, not an organization. This function is the one way to turn a
-- key hash into its organization and source: an exact match on one hash, nothing else readable (ADR 0007).
CREATE FUNCTION intake_source_for_key(p_hash text) RETURNS TABLE (organization_id uuid, source_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT s.organization_id, s.id FROM intake_sources s WHERE s.key_hash = p_hash;
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION intake_source_for_key(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON intake_sources TO reos_app';
    -- The intake log is append-only.
    EXECUTE 'GRANT SELECT, INSERT ON lead_intakes TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION intake_source_for_key(text) TO reos_app';
  END IF;
END $$;
