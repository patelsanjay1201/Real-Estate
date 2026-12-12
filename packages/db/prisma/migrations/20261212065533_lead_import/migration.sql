-- CreateTable
CREATE TABLE "lead_imports" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "total" INTEGER NOT NULL,
    "created" INTEGER NOT NULL,
    "repeated" INTEGER NOT NULL,
    "rejected" INTEGER NOT NULL,
    "defaults" JSONB NOT NULL,
    "results" JSONB NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lead_imports_organization_id_created_at_idx" ON "lead_imports"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "lead_imports_organization_id_id_key" ON "lead_imports"("organization_id", "id");

-- Sanity checks that hold whatever the application does.
ALTER TABLE "lead_imports" ADD CONSTRAINT "lead_imports_counts" CHECK (total >= 0 AND created >= 0 AND repeated >= 0 AND rejected >= 0 AND created + repeated + rejected = total);

-- Row-level security (see ADR 0004).
ALTER TABLE "lead_imports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lead_imports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "lead_imports" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- An import report is written once and never changed.
    EXECUTE 'GRANT SELECT, INSERT ON lead_imports TO reos_app';
  END IF;
END $$;
