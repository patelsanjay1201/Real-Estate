-- CreateEnum
CREATE TYPE "ScoreModelStatus" AS ENUM ('ACTIVE', 'RETIRED');

-- CreateTable
CREATE TABLE "lead_score_models" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "ScoreModelStatus" NOT NULL,
    "weights" JSONB NOT NULL,
    "metrics" JSONB NOT NULL,
    "horizon_days" INTEGER NOT NULL,
    "window_days" INTEGER NOT NULL,
    "trained_by_id" UUID NOT NULL,
    "trained_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retired_at" TIMESTAMPTZ(3),

    CONSTRAINT "lead_score_models_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_predictions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "model_id" UUID NOT NULL,
    "probability_bp" INTEGER NOT NULL,
    "factors" JSONB NOT NULL,
    "early" BOOLEAN NOT NULL,
    "scored_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lead_predictions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "lead_score_models_organization_id_id_key" ON "lead_score_models"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_score_models_organization_id_version_key" ON "lead_score_models"("organization_id", "version");

-- CreateIndex
CREATE INDEX "lead_predictions_organization_id_model_id_probability_bp_idx" ON "lead_predictions"("organization_id", "model_id", "probability_bp");

-- CreateIndex
CREATE UNIQUE INDEX "lead_predictions_organization_id_lead_id_model_id_key" ON "lead_predictions"("organization_id", "lead_id", "model_id");

-- AddForeignKey
ALTER TABLE "lead_score_models" ADD CONSTRAINT "lead_score_models_organization_id_trained_by_id_fkey" FOREIGN KEY ("organization_id", "trained_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lead_predictions" ADD CONSTRAINT "lead_predictions_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lead_predictions" ADD CONSTRAINT "lead_predictions_organization_id_model_id_fkey" FOREIGN KEY ("organization_id", "model_id") REFERENCES "lead_score_models"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Business rules the database enforces whatever the application does (ADR 0026).
CREATE UNIQUE INDEX lead_score_models_one_active ON lead_score_models (organization_id) WHERE status = 'ACTIVE';
ALTER TABLE "lead_score_models" ADD CONSTRAINT lead_score_models_retired CHECK ((status = 'RETIRED') = (retired_at IS NOT NULL));
ALTER TABLE "lead_score_models" ADD CONSTRAINT lead_score_models_days CHECK (horizon_days BETWEEN 7 AND 730 AND window_days BETWEEN 1 AND horizon_days);
ALTER TABLE "lead_predictions" ADD CONSTRAINT lead_predictions_probability CHECK (probability_bp BETWEEN 0 AND 10000);

ALTER TABLE "lead_score_models" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lead_score_models" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "lead_score_models" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "lead_predictions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lead_predictions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "lead_predictions" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- The daily rescoring job asks which organizations have an active model, then works in each one's tenant.
CREATE FUNCTION organizations_with_active_score_model() RETURNS TABLE (organization_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT m.organization_id FROM lead_score_models m WHERE m.status = 'ACTIVE';
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION organizations_with_active_score_model() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Models are retired, never deleted; predictions are replaced when a lead is scored again.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON lead_score_models TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON lead_predictions TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION organizations_with_active_score_model() TO reos_app';
  END IF;
END $$;
