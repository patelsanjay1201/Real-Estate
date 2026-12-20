-- CreateEnum
CREATE TYPE "SocialPlatform" AS ENUM ('FACEBOOK_PAGE', 'INSTAGRAM');

-- CreateEnum
CREATE TYPE "SocialAccountStatus" AS ENUM ('CONNECTED', 'NEEDS_RECONNECT', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "SocialConnectMethod" AS ENUM ('FACEBOOK_LOGIN', 'PASTED_TOKEN');

-- CreateEnum
CREATE TYPE "ComplianceRuleKind" AS ENUM ('REQUIRED_TEXT', 'BANNED_WORDS', 'RERA_NUMBER');

-- CreateEnum
CREATE TYPE "SocialApprovalMode" AS ENUM ('ALWAYS', 'PROJECT_OR_PRICE', 'PRICE_ONLY');

-- CreateTable
CREATE TABLE "social_accounts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "platform" "SocialPlatform" NOT NULL,
    "external_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "username" TEXT,
    "page_external_id" TEXT,
    "token_ciphertext" TEXT,
    "token_expires_at" TIMESTAMPTZ(3),
    "granted_permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "SocialAccountStatus" NOT NULL DEFAULT 'CONNECTED',
    "status_reason" TEXT,
    "connect_method" "SocialConnectMethod" NOT NULL,
    "facebook_user_id" TEXT,
    "last_checked_at" TIMESTAMPTZ(3),
    "connected_by_id" UUID,
    "connected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnected_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_account_projects" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_account_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_account_posters" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_account_posters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_assets" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "storage_provider" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "jpeg_key" TEXT NOT NULL,
    "jpeg_size_bytes" INTEGER NOT NULL,
    "original_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "scan_status" "DocumentScanStatus" NOT NULL,
    "scan_engine" TEXT,
    "scanned_at" TIMESTAMPTZ(3),
    "project_id" UUID,
    "campaign_id" UUID,
    "category" TEXT,
    "rights_owner" TEXT,
    "licence" TEXT,
    "consent_note" TEXT,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "uploaded_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "compliance_rules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID,
    "kind" "ComplianceRuleKind" NOT NULL,
    "value" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "compliance_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "festival_days" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "year" INTEGER NOT NULL,
    "reminder_days" INTEGER NOT NULL DEFAULT 14,
    "confirmed_by_id" UUID,
    "confirmed_at" TIMESTAMPTZ(3),
    "reminded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "festival_days_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "post_approval" "SocialApprovalMode" NOT NULL DEFAULT 'ALWAYS',
    "late_publish_minutes" INTEGER NOT NULL DEFAULT 120,
    "publish_max_attempts" INTEGER NOT NULL DEFAULT 6,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "social_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "social_accounts_organization_id_status_idx" ON "social_accounts"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_organization_id_id_key" ON "social_accounts"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_organization_id_platform_external_id_key" ON "social_accounts"("organization_id", "platform", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_account_projects_organization_id_id_key" ON "social_account_projects"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "social_account_projects_organization_id_account_id_project__key" ON "social_account_projects"("organization_id", "account_id", "project_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_account_posters_organization_id_id_key" ON "social_account_posters"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "social_account_posters_organization_id_account_id_member_id_key" ON "social_account_posters"("organization_id", "account_id", "member_id");

-- CreateIndex
CREATE INDEX "media_assets_organization_id_archived_idx" ON "media_assets"("organization_id", "archived");

-- CreateIndex
CREATE UNIQUE INDEX "media_assets_organization_id_id_key" ON "media_assets"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "media_assets_organization_id_checksum_key" ON "media_assets"("organization_id", "checksum");

-- CreateIndex
CREATE INDEX "compliance_rules_organization_id_active_idx" ON "compliance_rules"("organization_id", "active");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_rules_organization_id_id_key" ON "compliance_rules"("organization_id", "id");

-- CreateIndex
CREATE INDEX "festival_days_organization_id_date_idx" ON "festival_days"("organization_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "festival_days_organization_id_id_key" ON "festival_days"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "festival_days_organization_id_name_year_key" ON "festival_days"("organization_id", "name", "year");

-- CreateIndex
CREATE UNIQUE INDEX "social_settings_organization_id_key" ON "social_settings"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_settings_organization_id_id_key" ON "social_settings"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_organization_id_connected_by_id_fkey" FOREIGN KEY ("organization_id", "connected_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_account_projects" ADD CONSTRAINT "social_account_projects_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_account_projects" ADD CONSTRAINT "social_account_projects_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_account_posters" ADD CONSTRAINT "social_account_posters_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_account_posters" ADD CONSTRAINT "social_account_posters_organization_id_member_id_fkey" FOREIGN KEY ("organization_id", "member_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_organization_id_campaign_id_fkey" FOREIGN KEY ("organization_id", "campaign_id") REFERENCES "campaigns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_organization_id_uploaded_by_id_fkey" FOREIGN KEY ("organization_id", "uploaded_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "compliance_rules" ADD CONSTRAINT "compliance_rules_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "festival_days" ADD CONSTRAINT "festival_days_organization_id_confirmed_by_id_fkey" FOREIGN KEY ("organization_id", "confirmed_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Business rules the database enforces whatever the application does (ADR 0035).
ALTER TABLE "social_accounts" ADD CONSTRAINT social_accounts_values
  CHECK (external_id ~ '^[0-9]{1,40}$'
         AND length(btrim(name)) BETWEEN 1 AND 200
         AND (username IS NULL OR length(username) <= 100)
         AND (page_external_id IS NULL OR page_external_id ~ '^[0-9]{1,40}$')
         AND (status_reason IS NULL OR length(status_reason) <= 500)
         AND version >= 0);
-- An Instagram account always publishes through its linked Page; a disconnected account keeps no token.
ALTER TABLE "social_accounts" ADD CONSTRAINT social_accounts_instagram_page
  CHECK (platform <> 'INSTAGRAM' OR page_external_id IS NOT NULL);
ALTER TABLE "social_accounts" ADD CONSTRAINT social_accounts_token
  CHECK ((status = 'DISCONNECTED') = (token_ciphertext IS NULL) AND (status = 'DISCONNECTED') = (disconnected_at IS NOT NULL));
ALTER TABLE "media_assets" ADD CONSTRAINT media_assets_values
  CHECK (size_bytes > 0 AND jpeg_size_bytes > 0 AND width > 0 AND height > 0
         AND checksum ~ '^[0-9a-f]{64}$'
         AND content_type IN ('image/jpeg', 'image/png', 'image/webp')
         AND length(original_name) BETWEEN 1 AND 200
         AND (category IS NULL OR length(category) BETWEEN 1 AND 60)
         AND (rights_owner IS NULL OR length(rights_owner) <= 200)
         AND (licence IS NULL OR length(licence) <= 200)
         AND (consent_note IS NULL OR length(consent_note) <= 1000)
         AND version >= 0);
ALTER TABLE "compliance_rules" ADD CONSTRAINT compliance_rules_value CHECK (length(btrim(value)) BETWEEN 1 AND 500);
ALTER TABLE "festival_days" ADD CONSTRAINT festival_days_values
  CHECK (length(btrim(name)) BETWEEN 1 AND 80
         AND year = EXTRACT(YEAR FROM date)::int
         AND reminder_days BETWEEN 0 AND 90
         AND (confirmed_by_id IS NULL) = (confirmed_at IS NULL));
ALTER TABLE "social_settings" ADD CONSTRAINT social_settings_values
  CHECK (late_publish_minutes BETWEEN 0 AND 1440 AND publish_max_attempts BETWEEN 1 AND 10 AND version >= 0);

-- Tenant data like everything else.
ALTER TABLE "social_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_accounts" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "social_account_projects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_account_projects" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_account_projects" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "social_account_posters" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_account_posters" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_account_posters" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "media_assets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "media_assets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "media_assets" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "compliance_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "compliance_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "compliance_rules" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "festival_days" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "festival_days" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "festival_days" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "social_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_settings" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- Background jobs find the organizations with work without seeing any rows (as for Meta lead ads).
CREATE FUNCTION organizations_with_social_accounts() RETURNS TABLE (organization_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT DISTINCT a.organization_id FROM social_accounts a WHERE a.status = 'CONNECTED';
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION organizations_with_social_accounts() FROM PUBLIC;

-- Festivals whose reminder may be due (the job checks the exact day in each organization's timezone).
CREATE FUNCTION organizations_with_festivals_due(p_today date) RETURNS TABLE (organization_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT DISTINCT f.organization_id FROM festival_days f
    WHERE f.reminded_at IS NULL AND f.confirmed_at IS NOT NULL AND f.reminder_days > 0
      AND f.date >= p_today - 1 AND f.date - f.reminder_days <= p_today + 1;
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION organizations_with_festivals_due(date) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Accounts are disconnected, never deleted: their posts' results refer to them.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (name, username, page_external_id, token_ciphertext, token_expires_at, granted_permissions, status, status_reason, connect_method, facebook_user_id, last_checked_at, connected_by_id, connected_at, disconnected_at, updated_at, version) ON social_accounts TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, DELETE ON social_account_projects TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, DELETE ON social_account_posters TO reos_app';
    -- The file, its checksum and who uploaded it never change; images are archived, not deleted.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (project_id, campaign_id, category, rights_owner, licence, consent_note, archived, updated_at, version) ON media_assets TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (value, active, updated_at) ON compliance_rules TO reos_app';
    -- A festival without posts can be removed (posts keep theirs: the foreign key refuses the delete).
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (date, reminder_days, confirmed_by_id, confirmed_at, reminded_at, updated_at), DELETE ON festival_days TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (post_approval, late_publish_minutes, publish_max_attempts, updated_by_id, updated_at, version) ON social_settings TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION organizations_with_social_accounts() TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION organizations_with_festivals_due(date) TO reos_app';
  END IF;
END $$;
