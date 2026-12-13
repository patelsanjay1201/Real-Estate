-- CreateEnum
CREATE TYPE "PortalAccountStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE 'PORTAL_ACCESS_GRANTED';
ALTER TYPE "ActivityType" ADD VALUE 'PORTAL_ACCESS_REVOKED';

-- CreateTable
CREATE TABLE "portal_accounts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "status" "PortalAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "invited_by_id" UUID NOT NULL,
    "revoked_by_id" UUID,
    "revoked_at" TIMESTAMPTZ(3),
    "last_login_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "portal_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_login_codes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_login_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_sessions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "ip" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "portal_accounts_organization_id_id_key" ON "portal_accounts"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "portal_accounts_organization_id_contact_id_key" ON "portal_accounts"("organization_id", "contact_id");

-- CreateIndex
CREATE UNIQUE INDEX "portal_accounts_organization_id_email_key" ON "portal_accounts"("organization_id", "email");

-- CreateIndex
CREATE INDEX "portal_login_codes_organization_id_account_id_created_at_idx" ON "portal_login_codes"("organization_id", "account_id", "created_at");

-- CreateIndex
CREATE INDEX "portal_sessions_organization_id_account_id_idx" ON "portal_sessions"("organization_id", "account_id");

-- AddForeignKey
ALTER TABLE "portal_accounts" ADD CONSTRAINT "portal_accounts_organization_id_contact_id_fkey" FOREIGN KEY ("organization_id", "contact_id") REFERENCES "contacts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "portal_accounts" ADD CONSTRAINT "portal_accounts_organization_id_invited_by_id_fkey" FOREIGN KEY ("organization_id", "invited_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "portal_accounts" ADD CONSTRAINT "portal_accounts_organization_id_revoked_by_id_fkey" FOREIGN KEY ("organization_id", "revoked_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "portal_login_codes" ADD CONSTRAINT "portal_login_codes_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "portal_accounts"("organization_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "portal_sessions" ADD CONSTRAINT "portal_sessions_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "portal_accounts"("organization_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;


-- Business rules the database enforces whatever the application does (ADR 0023).
ALTER TABLE "portal_accounts" ADD CONSTRAINT portal_accounts_email_lower CHECK (email = lower(email) AND position('@' IN email) > 1);
ALTER TABLE "portal_accounts" ADD CONSTRAINT portal_accounts_revoked CHECK ((status = 'REVOKED') = (revoked_at IS NOT NULL AND revoked_by_id IS NOT NULL));
ALTER TABLE "portal_login_codes" ADD CONSTRAINT portal_login_codes_hash CHECK (code_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE "portal_login_codes" ADD CONSTRAINT portal_login_codes_attempts CHECK (attempts BETWEEN 0 AND 5);

ALTER TABLE "portal_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "portal_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "portal_accounts" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "portal_login_codes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "portal_login_codes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "portal_login_codes" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "portal_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "portal_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "portal_sessions" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- A customer signing in names their organization by its slug. This resolves an active organization's id and
-- nothing else, so the sign-in can then run in a normal tenant transaction.
CREATE FUNCTION active_organization_by_slug(p_slug text) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v uuid;
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  SELECT o.id INTO v FROM organizations o WHERE o.slug = p_slug AND o.status::text = 'ACTIVE';
  PERFORM set_config('app.rls_bypass', '', true);
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION active_organization_by_slug(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Access is revoked, never deleted.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON portal_accounts TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON portal_login_codes TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON portal_sessions TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION active_organization_by_slug(text) TO reos_app';
  END IF;
END $$;
