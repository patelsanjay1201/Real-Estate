-- CreateEnum
CREATE TYPE "NotificationEmailStatus" AS ENUM ('WAITING', 'SENDING', 'SENT', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "TouchKind" AS ENUM ('NEW_LEAD', 'REPEAT_INQUIRY', 'IMPORTED');

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "link" TEXT,
    "entity_type" TEXT,
    "entity_id" UUID,
    "dedupe_key" TEXT NOT NULL,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_emails" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "status" "NotificationEmailStatus" NOT NULL DEFAULT 'WAITING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_emails_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_rules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "role_id" UUID NOT NULL,
    "max_amount_minor" BIGINT,
    "currency" CHAR(3) NOT NULL,
    "version" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retired_at" TIMESTAMPTZ(3),

    CONSTRAINT "approval_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_touches" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "kind" "TouchKind" NOT NULL,
    "source" "LeadSource" NOT NULL,
    "source_detail" TEXT,
    "intake_source_id" UUID,
    "campaign_id" UUID,
    "campaign_text" TEXT,
    "utm_source" TEXT,
    "utm_medium" TEXT,
    "utm_campaign" TEXT,
    "utm_content" TEXT,
    "utm_term" TEXT,
    "ad_platform" TEXT,
    "external_campaign_id" TEXT,
    "external_ad_set_id" TEXT,
    "external_ad_id" TEXT,
    "external_form_id" TEXT,
    "landing_page" TEXT,
    "event_type" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "activity_id" UUID,
    "is_first" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_touches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notifications_organization_id_member_id_created_at_idx" ON "notifications"("organization_id", "member_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_organization_id_id_key" ON "notifications"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_organization_id_member_id_dedupe_key_key" ON "notifications"("organization_id", "member_id", "dedupe_key");

-- CreateIndex
CREATE UNIQUE INDEX "notification_emails_organization_id_id_key" ON "notification_emails"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_emails_organization_id_notification_id_key" ON "notification_emails"("organization_id", "notification_id");

-- CreateIndex
CREATE INDEX "approval_rules_organization_id_action_active_idx" ON "approval_rules"("organization_id", "action", "active");

-- CreateIndex
CREATE UNIQUE INDEX "approval_rules_organization_id_id_key" ON "approval_rules"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_rules_organization_id_action_role_id_version_key" ON "approval_rules"("organization_id", "action", "role_id", "version");

-- CreateIndex
CREATE INDEX "lead_touches_organization_id_lead_id_occurred_at_idx" ON "lead_touches"("organization_id", "lead_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "lead_touches_organization_id_id_key" ON "lead_touches"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_touches_organization_id_event_type_event_id_key" ON "lead_touches"("organization_id", "event_type", "event_id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_touches_organization_id_activity_id_key" ON "lead_touches"("organization_id", "activity_id");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_member_id_fkey" FOREIGN KEY ("organization_id", "member_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "notification_emails" ADD CONSTRAINT "notification_emails_organization_id_notification_id_fkey" FOREIGN KEY ("organization_id", "notification_id") REFERENCES "notifications"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_rules" ADD CONSTRAINT "approval_rules_organization_id_role_id_fkey" FOREIGN KEY ("organization_id", "role_id") REFERENCES "roles"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lead_touches" ADD CONSTRAINT "lead_touches_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lead_touches" ADD CONSTRAINT "lead_touches_organization_id_contact_id_fkey" FOREIGN KEY ("organization_id", "contact_id") REFERENCES "contacts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lead_touches" ADD CONSTRAINT "lead_touches_organization_id_intake_source_id_fkey" FOREIGN KEY ("organization_id", "intake_source_id") REFERENCES "intake_sources"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Business rules the database enforces whatever the application does (ADRs 0031 to 0033).
ALTER TABLE "notifications" ADD CONSTRAINT notifications_text
  CHECK (length(btrim(kind)) BETWEEN 1 AND 80 AND length(btrim(title)) BETWEEN 1 AND 200 AND length(dedupe_key) BETWEEN 1 AND 200
         AND (body IS NULL OR length(body) <= 2000) AND (link IS NULL OR (link LIKE '/%' AND length(link) <= 500)));
ALTER TABLE "notification_emails" ADD CONSTRAINT notification_emails_attempts CHECK (attempts BETWEEN 0 AND 100);
ALTER TABLE "notification_emails" ADD CONSTRAINT notification_emails_sent CHECK ((status = 'SENT') = (sent_at IS NOT NULL));
ALTER TABLE "approval_rules" ADD CONSTRAINT approval_rules_values
  CHECK (version >= 1 AND (max_amount_minor IS NULL OR max_amount_minor >= 0) AND currency ~ '^[A-Z]{3}$' AND length(btrim(action)) BETWEEN 1 AND 40);
ALTER TABLE "approval_rules" ADD CONSTRAINT approval_rules_retired CHECK (active = (retired_at IS NULL));
-- One rule in force per role and action.
CREATE UNIQUE INDEX approval_rules_one_active ON approval_rules (organization_id, action, role_id) WHERE active;
ALTER TABLE "lead_touches" ADD CONSTRAINT lead_touches_event CHECK (length(event_type) BETWEEN 1 AND 40 AND length(event_id) BETWEEN 1 AND 200);
ALTER TABLE "lead_touches" ADD CONSTRAINT lead_touches_ad_platform CHECK (ad_platform IS NULL OR ad_platform IN ('GOOGLE', 'META'));
-- Exactly one first touch per lead (at most one here; lead entry always sets one).
CREATE UNIQUE INDEX lead_touches_one_first ON lead_touches (organization_id, lead_id) WHERE is_first;
-- The email job looks for waiting rows that are due, and claims that lapsed.
CREATE INDEX notification_emails_due ON notification_emails (next_attempt_at) WHERE status IN ('WAITING', 'SENDING');
CREATE INDEX notifications_unread ON notifications (organization_id, member_id) WHERE read_at IS NULL;

-- A member reads and marks only their own notices. Anyone working in the organization (a member's
-- request, the SLA sweep) may write a notice for another member; the email job reads every notice of
-- the organization it works in, and says so by setting app.system_job.
CREATE OR REPLACE FUNCTION app_system_job() RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.system_job', true), '') = 'on' $$;
CREATE OR REPLACE FUNCTION app_is_own_member(member uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM memberships m WHERE m.id = member AND m.user_id = app_current_user()) $$;

ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;
CREATE POLICY notifications_insert ON "notifications" FOR INSERT
  WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
CREATE POLICY notifications_select ON "notifications" FOR SELECT
  USING ((organization_id = app_current_org() AND (app_is_own_member(member_id) OR app_system_job())) OR app_rls_bypass());
CREATE POLICY notifications_update ON "notifications" FOR UPDATE
  USING ((organization_id = app_current_org() AND app_is_own_member(member_id)) OR app_rls_bypass())
  WITH CHECK ((organization_id = app_current_org() AND app_is_own_member(member_id)) OR app_rls_bypass());
ALTER TABLE "notification_emails" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification_emails" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "notification_emails" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "approval_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "approval_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "approval_rules" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "lead_touches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lead_touches" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "lead_touches" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- The email job asks which organizations have email due, then works in each one's tenant.
CREATE FUNCTION organizations_with_notification_email_due(at timestamptz) RETURNS TABLE (organization_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY
    SELECT DISTINCT e.organization_id FROM notification_emails e
    WHERE e.status IN ('WAITING', 'SENDING') AND e.next_attempt_at <= at;
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION organizations_with_notification_email_due(timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Notices are never deleted; only their read time changes.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (read_at) ON notifications TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (status, attempts, next_attempt_at, last_error, sent_at, updated_at) ON notification_emails TO reos_app';
    -- Rules are never edited: a change is a new version, and the old one is only retired.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (active, retired_at) ON approval_rules TO reos_app';
    -- Touches are append-only except which one is the lead''s first.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (is_first) ON lead_touches TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION organizations_with_notification_email_due(timestamptz) TO reos_app';
  END IF;
END $$;
