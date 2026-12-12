-- CreateEnum
CREATE TYPE "LeadSource" AS ENUM ('WEBSITE', 'LANDING_PAGE', 'GOOGLE_ADS', 'META_ADS', 'FACEBOOK', 'INSTAGRAM', 'PORTAL_99ACRES', 'PORTAL_MAGICBRICKS', 'PORTAL_HOUSING', 'PORTAL_NOBROKER', 'WHATSAPP', 'VOICE_AGENT', 'INCOMING_CALL', 'EMAIL', 'WALK_IN', 'REFERRAL', 'CHANNEL_PARTNER', 'MANUAL', 'CSV_IMPORT');

-- CreateEnum
CREATE TYPE "StageCategory" AS ENUM ('OPEN', 'WON', 'LOST');

-- CreateEnum
CREATE TYPE "Qualification" AS ENUM ('UNQUALIFIED', 'QUALIFIED', 'DISQUALIFIED');

-- CreateEnum
CREATE TYPE "ActivityType" AS ENUM ('CREATED', 'NOTE', 'CALL_LOGGED', 'STAGE_CHANGED', 'ASSIGNED', 'UPDATED', 'REPEAT_INQUIRY');

-- CreateEnum
CREATE TYPE "DataOrigin" AS ENUM ('HUMAN', 'SYSTEM', 'AI_SUGGESTED');

-- CreateTable
CREATE TABLE "contacts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "alt_phone" TEXT,
    "city" TEXT,
    "call_opt_in" BOOLEAN NOT NULL DEFAULT true,
    "whatsapp_opt_in" BOOLEAN NOT NULL DEFAULT false,
    "sms_opt_in" BOOLEAN NOT NULL DEFAULT false,
    "email_opt_in" BOOLEAN NOT NULL DEFAULT false,
    "dnd" BOOLEAN NOT NULL DEFAULT false,
    "consent_source" TEXT,
    "consent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pipeline_stages" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "category" "StageCategory" NOT NULL,
    "system_controlled" BOOLEAN NOT NULL DEFAULT false,
    "required_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "pipeline_stages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pipeline_transitions" (
    "organization_id" UUID NOT NULL,
    "from_stage_id" UUID NOT NULL,
    "to_stage_id" UUID NOT NULL,

    CONSTRAINT "pipeline_transitions_pkey" PRIMARY KEY ("organization_id","from_stage_id","to_stage_id")
);

-- CreateTable
CREATE TABLE "leads" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "source" "LeadSource" NOT NULL,
    "source_detail" TEXT,
    "campaign" TEXT,
    "project_id" UUID,
    "preferred_unit_type_id" UUID,
    "budget_min_minor" BIGINT,
    "budget_max_minor" BIGINT,
    "bedrooms" INTEGER,
    "requirements" TEXT,
    "owner_id" UUID,
    "stage_id" UUID NOT NULL,
    "qualification" "Qualification" NOT NULL DEFAULT 'UNQUALIFIED',
    "score" INTEGER,
    "score_origin" "DataOrigin",
    "last_interaction_at" TIMESTAMPTZ(3),
    "next_follow_up_at" TIMESTAMPTZ(3),
    "stage_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lost_reason" TEXT,
    "closed_at" TIMESTAMPTZ(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_activities" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "type" "ActivityType" NOT NULL,
    "origin" "DataOrigin" NOT NULL DEFAULT 'HUMAN',
    "body" TEXT,
    "data" JSONB,
    "actor_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_activities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "contacts_organization_id_email_idx" ON "contacts"("organization_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "contacts_organization_id_phone_key" ON "contacts"("organization_id", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "contacts_organization_id_id_key" ON "contacts"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "pipeline_stages_organization_id_key_key" ON "pipeline_stages"("organization_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "pipeline_stages_organization_id_id_key" ON "pipeline_stages"("organization_id", "id");

-- CreateIndex
CREATE INDEX "leads_organization_id_stage_id_idx" ON "leads"("organization_id", "stage_id");

-- CreateIndex
CREATE INDEX "leads_organization_id_owner_id_stage_id_idx" ON "leads"("organization_id", "owner_id", "stage_id");

-- CreateIndex
CREATE INDEX "leads_organization_id_contact_id_idx" ON "leads"("organization_id", "contact_id");

-- CreateIndex
CREATE INDEX "leads_organization_id_project_id_idx" ON "leads"("organization_id", "project_id");

-- CreateIndex
CREATE INDEX "leads_organization_id_next_follow_up_at_idx" ON "leads"("organization_id", "next_follow_up_at");

-- CreateIndex
CREATE UNIQUE INDEX "leads_organization_id_id_key" ON "leads"("organization_id", "id");

-- CreateIndex
CREATE INDEX "lead_activities_organization_id_lead_id_created_at_idx" ON "lead_activities"("organization_id", "lead_id", "created_at");

-- AddForeignKey
ALTER TABLE "pipeline_transitions" ADD CONSTRAINT "pipeline_transitions_organization_id_from_stage_id_fkey" FOREIGN KEY ("organization_id", "from_stage_id") REFERENCES "pipeline_stages"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pipeline_transitions" ADD CONSTRAINT "pipeline_transitions_organization_id_to_stage_id_fkey" FOREIGN KEY ("organization_id", "to_stage_id") REFERENCES "pipeline_stages"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_organization_id_contact_id_fkey" FOREIGN KEY ("organization_id", "contact_id") REFERENCES "contacts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_organization_id_stage_id_fkey" FOREIGN KEY ("organization_id", "stage_id") REFERENCES "pipeline_stages"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_preferred_unit_type_id_fkey" FOREIGN KEY ("preferred_unit_type_id") REFERENCES "unit_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "memberships"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_activities" ADD CONSTRAINT "lead_activities_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Sanity checks that hold whatever the application does.
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_phone_e164" CHECK (phone ~ '^\+[1-9][0-9]{6,14}$');
ALTER TABLE "leads" ADD CONSTRAINT "leads_score_range" CHECK (score IS NULL OR score BETWEEN 0 AND 100);
ALTER TABLE "leads" ADD CONSTRAINT "leads_budget_positive" CHECK ((budget_min_minor IS NULL OR budget_min_minor > 0) AND (budget_max_minor IS NULL OR budget_max_minor > 0));
ALTER TABLE "leads" ADD CONSTRAINT "leads_budget_order" CHECK (budget_min_minor IS NULL OR budget_max_minor IS NULL OR budget_min_minor <= budget_max_minor);
ALTER TABLE "leads" ADD CONSTRAINT "leads_bedrooms_range" CHECK (bedrooms IS NULL OR bedrooms BETWEEN 0 AND 20);
ALTER TABLE "pipeline_transitions" ADD CONSTRAINT "pipeline_transitions_not_self" CHECK (from_stage_id <> to_stage_id);

-- Row-level security for the new tenant tables (see ADR 0004).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contacts','pipeline_stages','pipeline_transitions','leads','lead_activities']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON contacts, pipeline_stages, pipeline_transitions, leads TO reos_app';
    -- The customer timeline is append-only, like the audit log.
    EXECUTE 'GRANT SELECT, INSERT ON lead_activities TO reos_app';
  END IF;
END $$;
