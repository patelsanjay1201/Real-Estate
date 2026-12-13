-- CreateEnum
CREATE TYPE "AiSuggestionKind" AS ENUM ('QUALIFICATION');

-- CreateEnum
CREATE TYPE "AiSuggestionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'SUPERSEDED', 'INVALID');

-- CreateTable
CREATE TABLE "ai_suggestions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "kind" "AiSuggestionKind" NOT NULL,
    "status" "AiSuggestionStatus" NOT NULL,
    "output" JSONB NOT NULL,
    "error" TEXT,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "requested_by_id" UUID NOT NULL,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_suggestions_organization_id_lead_id_created_at_idx" ON "ai_suggestions"("organization_id", "lead_id", "created_at");

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_organization_id_requested_by_id_fkey" FOREIGN KEY ("organization_id", "requested_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_organization_id_decided_by_id_fkey" FOREIGN KEY ("organization_id", "decided_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- At most one suggestion of each kind waits for a decision per lead.
CREATE UNIQUE INDEX "ai_suggestions_one_pending" ON "ai_suggestions"("organization_id", "lead_id", "kind") WHERE status = 'PENDING';
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_decided" CHECK ((status IN ('ACCEPTED', 'REJECTED')) = (decided_at IS NOT NULL));

-- Row-level security (see ADR 0004).
ALTER TABLE "ai_suggestions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_suggestions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ai_suggestions" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Kept as a record of what the AI proposed: no DELETE.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON ai_suggestions TO reos_app';
  END IF;
END $$;
