-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'WAITING_APPROVAL', 'APPROVED', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'REJECTED', 'COMPLETED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "CampaignType" AS ENUM ('PAID', 'ORGANIC', 'OFFLINE');

-- CreateEnum
CREATE TYPE "AdPlatform" AS ENUM ('META', 'GOOGLE');

-- CreateEnum
CREATE TYPE "ExternalRefLevel" AS ENUM ('CAMPAIGN', 'AD_SET', 'AD', 'LEAD_FORM');

-- AlterTable
ALTER TABLE "intake_sources" ADD COLUMN     "campaign_id" UUID;

-- AlterTable
ALTER TABLE "lead_touches" ADD COLUMN     "campaign_match" TEXT;

-- CreateTable
CREATE TABLE "campaigns" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "objective" TEXT,
    "type" "CampaignType" NOT NULL,
    "channel" TEXT NOT NULL,
    "owner_id" UUID,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "start_date" DATE,
    "end_date" DATE,
    "target_location" TEXT,
    "target_audience" TEXT,
    "landing_page" TEXT,
    "utm_source" TEXT,
    "utm_medium" TEXT,
    "imported" BOOLEAN NOT NULL DEFAULT false,
    "status_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_external_refs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "platform" "AdPlatform" NOT NULL,
    "level" "ExternalRefLevel" NOT NULL,
    "external_id" TEXT NOT NULL,
    "label" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_external_refs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_channels" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "campaign_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_objectives" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "campaign_objectives_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "attribution_order" TEXT[],
    "name_matching" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "marketing_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "campaigns_organization_id_status_idx" ON "campaigns"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_organization_id_id_key" ON "campaigns"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_organization_id_code_key" ON "campaigns"("organization_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_organization_id_company_id_name_key" ON "campaigns"("organization_id", "company_id", "name");

-- CreateIndex
CREATE INDEX "campaign_external_refs_organization_id_campaign_id_idx" ON "campaign_external_refs"("organization_id", "campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_external_refs_organization_id_id_key" ON "campaign_external_refs"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_external_refs_organization_id_platform_level_exter_key" ON "campaign_external_refs"("organization_id", "platform", "level", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_channels_organization_id_id_key" ON "campaign_channels"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_channels_organization_id_key_key" ON "campaign_channels"("organization_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_objectives_organization_id_id_key" ON "campaign_objectives"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_objectives_organization_id_key_key" ON "campaign_objectives"("organization_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "marketing_settings_organization_id_key" ON "marketing_settings"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "marketing_settings_organization_id_id_key" ON "marketing_settings"("organization_id", "id");

-- CreateIndex
CREATE INDEX "lead_touches_organization_id_campaign_id_idx" ON "lead_touches"("organization_id", "campaign_id");

-- AddForeignKey
ALTER TABLE "intake_sources" ADD CONSTRAINT "intake_sources_organization_id_campaign_id_fkey" FOREIGN KEY ("organization_id", "campaign_id") REFERENCES "campaigns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lead_touches" ADD CONSTRAINT "lead_touches_organization_id_campaign_id_fkey" FOREIGN KEY ("organization_id", "campaign_id") REFERENCES "campaigns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_organization_id_company_id_fkey" FOREIGN KEY ("organization_id", "company_id") REFERENCES "companies"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_organization_id_owner_id_fkey" FOREIGN KEY ("organization_id", "owner_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_organization_id_created_by_id_fkey" FOREIGN KEY ("organization_id", "created_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_organization_id_channel_fkey" FOREIGN KEY ("organization_id", "channel") REFERENCES "campaign_channels"("organization_id", "key") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_organization_id_objective_fkey" FOREIGN KEY ("organization_id", "objective") REFERENCES "campaign_objectives"("organization_id", "key") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaign_external_refs" ADD CONSTRAINT "campaign_external_refs_organization_id_campaign_id_fkey" FOREIGN KEY ("organization_id", "campaign_id") REFERENCES "campaigns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Business rules the database enforces whatever the application does (ADR 0034).
ALTER TABLE "campaigns" ADD CONSTRAINT campaigns_code
  CHECK (code ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$' AND length(code) BETWEEN 2 AND 40);
ALTER TABLE "campaigns" ADD CONSTRAINT campaigns_text
  CHECK (length(btrim(name)) BETWEEN 1 AND 200
         AND (description IS NULL OR length(description) <= 2000)
         AND (target_location IS NULL OR length(target_location) <= 500)
         AND (target_audience IS NULL OR length(target_audience) <= 1000)
         AND (landing_page IS NULL OR (landing_page ~* '^https?://' AND length(landing_page) <= 1000))
         AND (utm_source IS NULL OR length(utm_source) BETWEEN 1 AND 100)
         AND (utm_medium IS NULL OR length(utm_medium) BETWEEN 1 AND 100));
ALTER TABLE "campaigns" ADD CONSTRAINT campaigns_dates CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date);
ALTER TABLE "campaigns" ADD CONSTRAINT campaigns_version CHECK (version >= 0);
ALTER TABLE "campaign_external_refs" ADD CONSTRAINT campaign_external_refs_values
  CHECK (external_id ~ '^[A-Za-z0-9_.:-]{1,100}$' AND (label IS NULL OR length(label) <= 120));
ALTER TABLE "campaign_channels" ADD CONSTRAINT campaign_channels_values
  CHECK (key ~ '^[a-z0-9_]{2,40}$' AND length(btrim(label)) BETWEEN 1 AND 80);
ALTER TABLE "campaign_objectives" ADD CONSTRAINT campaign_objectives_values
  CHECK (key ~ '^[a-z0-9_]{2,40}$' AND length(btrim(label)) BETWEEN 1 AND 80);
-- The four matching steps, each once, in any order.
ALTER TABLE "marketing_settings" ADD CONSTRAINT marketing_settings_order
  CHECK (attribution_order @> ARRAY['AD_ID', 'UTM', 'SOURCE', 'NAME']::text[] AND cardinality(attribution_order) = 4);
ALTER TABLE "lead_touches" ADD CONSTRAINT lead_touches_campaign_match
  CHECK ((campaign_match IS NULL) = (campaign_id IS NULL)
         AND (campaign_match IS NULL OR campaign_match IN ('MANUAL', 'AD_ID', 'UTM', 'SOURCE', 'NAME', 'IMPORTED')));

-- A touch's campaign is set once (when it is written, or by the backfill) and then never changes, so
-- attribution cannot be rewritten after the fact.
CREATE FUNCTION lead_touches_campaign_set_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.campaign_id IS NOT NULL AND (NEW.campaign_id IS DISTINCT FROM OLD.campaign_id OR NEW.campaign_match IS DISTINCT FROM OLD.campaign_match) THEN
    RAISE EXCEPTION 'A lead touch''s campaign cannot be changed once set' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lead_touches_campaign_set_once BEFORE UPDATE ON lead_touches
  FOR EACH ROW EXECUTE FUNCTION lead_touches_campaign_set_once();

-- Campaigns and settings are tenant data like everything else.
ALTER TABLE "campaigns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "campaigns" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "campaigns" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "campaign_external_refs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "campaign_external_refs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "campaign_external_refs" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "campaign_channels" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "campaign_channels" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "campaign_channels" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "campaign_objectives" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "campaign_objectives" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "campaign_objectives" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "marketing_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "marketing_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "marketing_settings" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Campaigns are archived, never deleted; who made one and whether it was imported never change.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (company_id, project_id, code, name, description, objective, type, channel, owner_id, status, start_date, end_date, target_location, target_audience, landing_page, utm_source, utm_medium, status_changed_at, updated_at, version) ON campaigns TO reos_app';
    -- An ad id is added or taken off; the audit log keeps the history.
    EXECUTE 'GRANT SELECT, INSERT, DELETE ON campaign_external_refs TO reos_app';
    -- List entries are switched off, never deleted or re-keyed, because campaigns refer to their keys.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (label, active, position, updated_at) ON campaign_channels TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (label, active, position, updated_at) ON campaign_objectives TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (attribution_order, name_matching, updated_by_id, updated_at, version) ON marketing_settings TO reos_app';
    -- Touches stay append-only except the first-touch flag and the campaign, which is set once (trigger above).
    EXECUTE 'GRANT UPDATE (campaign_id, campaign_match) ON lead_touches TO reos_app';
  END IF;
END $$;
