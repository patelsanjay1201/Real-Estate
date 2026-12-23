-- CreateEnum
CREATE TYPE "PartnerStatus" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "CommissionType" AS ENUM ('PERCENT', 'FIXED');

-- CreateEnum
CREATE TYPE "PartnerUserStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "PartnerRegistrationStatus" AS ENUM ('PROTECTED', 'DUPLICATE', 'EXPIRED', 'RELEASED');

-- CreateEnum
CREATE TYPE "PartnerCommissionStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PAID', 'CANCELLED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE 'PARTNER_REGISTERED';
ALTER TYPE "ActivityType" ADD VALUE 'PARTNER_PROTECTION_RELEASED';

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "partner_protection_days" INTEGER NOT NULL DEFAULT 90;

-- CreateTable
CREATE TABLE "channel_partners" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "firm_name" TEXT NOT NULL,
    "rera_number" TEXT,
    "contact_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "city" TEXT,
    "pan" TEXT,
    "gstin" TEXT,
    "status" "PartnerStatus" NOT NULL DEFAULT 'PENDING',
    "suspend_reason" TEXT,
    "commission_type" "CommissionType",
    "commission_rate_bps" INTEGER,
    "commission_fixed_minor" BIGINT,
    "notes" TEXT,
    "manager_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "channel_partners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_users" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "partner_id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "status" "PartnerUserStatus" NOT NULL DEFAULT 'ACTIVE',
    "invited_by_id" UUID NOT NULL,
    "revoked_by_id" UUID,
    "revoked_at" TIMESTAMPTZ(3),
    "last_login_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "partner_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_login_codes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "partner_login_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_sessions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "ip" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "partner_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_lead_registrations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "partner_id" UUID NOT NULL,
    "status" "PartnerRegistrationStatus" NOT NULL,
    "contact_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "project_id" UUID,
    "customer_name" TEXT NOT NULL,
    "customer_phone" TEXT NOT NULL,
    "customer_email" TEXT,
    "requirements" TEXT,
    "registered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "protected_until" TIMESTAMPTZ(3),
    "commission_type" "CommissionType" NOT NULL,
    "commission_rate_bps" INTEGER,
    "commission_fixed_minor" BIGINT,
    "registered_by_id" UUID,
    "partner_user_id" UUID,
    "released_by_id" UUID,
    "released_at" TIMESTAMPTZ(3),
    "release_reason" TEXT,

    CONSTRAINT "partner_lead_registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_commissions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "partner_id" UUID NOT NULL,
    "registration_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "status" "PartnerCommissionStatus" NOT NULL DEFAULT 'DRAFT',
    "basis_minor" BIGINT NOT NULL,
    "commission_type" "CommissionType" NOT NULL,
    "rate_bps" INTEGER,
    "computed_minor" BIGINT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "adjust_reason" TEXT,
    "currency" CHAR(3) NOT NULL,
    "submitted_by_id" UUID,
    "submitted_at" TIMESTAMPTZ(3),
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "return_reason" TEXT,
    "paid_by_id" UUID,
    "paid_at" TIMESTAMPTZ(3),
    "paid_reference" TEXT,
    "booking_cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "partner_commissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "channel_partners_organization_id_status_idx" ON "channel_partners"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "channel_partners_organization_id_id_key" ON "channel_partners"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "channel_partners_organization_id_rera_number_key" ON "channel_partners"("organization_id", "rera_number");

-- CreateIndex
CREATE INDEX "partner_users_organization_id_partner_id_idx" ON "partner_users"("organization_id", "partner_id");

-- CreateIndex
CREATE UNIQUE INDEX "partner_users_organization_id_id_key" ON "partner_users"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "partner_users_organization_id_email_key" ON "partner_users"("organization_id", "email");

-- CreateIndex
CREATE INDEX "partner_login_codes_organization_id_user_id_created_at_idx" ON "partner_login_codes"("organization_id", "user_id", "created_at");

-- CreateIndex
CREATE INDEX "partner_sessions_organization_id_user_id_idx" ON "partner_sessions"("organization_id", "user_id");

-- CreateIndex
CREATE INDEX "partner_lead_registrations_organization_id_partner_id_regis_idx" ON "partner_lead_registrations"("organization_id", "partner_id", "registered_at");

-- CreateIndex
CREATE INDEX "partner_lead_registrations_organization_id_contact_id_idx" ON "partner_lead_registrations"("organization_id", "contact_id");

-- CreateIndex
CREATE INDEX "partner_lead_registrations_organization_id_lead_id_idx" ON "partner_lead_registrations"("organization_id", "lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "partner_lead_registrations_organization_id_id_key" ON "partner_lead_registrations"("organization_id", "id");

-- CreateIndex
CREATE INDEX "partner_commissions_organization_id_status_created_at_idx" ON "partner_commissions"("organization_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "partner_commissions_organization_id_partner_id_idx" ON "partner_commissions"("organization_id", "partner_id");

-- CreateIndex
CREATE UNIQUE INDEX "partner_commissions_organization_id_id_key" ON "partner_commissions"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "partner_commissions_organization_id_booking_id_key" ON "partner_commissions"("organization_id", "booking_id");

-- AddForeignKey
ALTER TABLE "channel_partners" ADD CONSTRAINT "channel_partners_organization_id_manager_id_fkey" FOREIGN KEY ("organization_id", "manager_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "channel_partners" ADD CONSTRAINT "channel_partners_organization_id_created_by_id_fkey" FOREIGN KEY ("organization_id", "created_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_users" ADD CONSTRAINT "partner_users_organization_id_partner_id_fkey" FOREIGN KEY ("organization_id", "partner_id") REFERENCES "channel_partners"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_users" ADD CONSTRAINT "partner_users_organization_id_invited_by_id_fkey" FOREIGN KEY ("organization_id", "invited_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_users" ADD CONSTRAINT "partner_users_organization_id_revoked_by_id_fkey" FOREIGN KEY ("organization_id", "revoked_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_login_codes" ADD CONSTRAINT "partner_login_codes_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "partner_users"("organization_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_sessions" ADD CONSTRAINT "partner_sessions_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "partner_users"("organization_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_lead_registrations" ADD CONSTRAINT "partner_lead_registrations_organization_id_partner_id_fkey" FOREIGN KEY ("organization_id", "partner_id") REFERENCES "channel_partners"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_lead_registrations" ADD CONSTRAINT "partner_lead_registrations_organization_id_contact_id_fkey" FOREIGN KEY ("organization_id", "contact_id") REFERENCES "contacts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_lead_registrations" ADD CONSTRAINT "partner_lead_registrations_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_lead_registrations" ADD CONSTRAINT "partner_lead_registrations_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_lead_registrations" ADD CONSTRAINT "partner_lead_registrations_organization_id_registered_by_i_fkey" FOREIGN KEY ("organization_id", "registered_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_lead_registrations" ADD CONSTRAINT "partner_lead_registrations_organization_id_partner_user_id_fkey" FOREIGN KEY ("organization_id", "partner_user_id") REFERENCES "partner_users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_lead_registrations" ADD CONSTRAINT "partner_lead_registrations_organization_id_released_by_id_fkey" FOREIGN KEY ("organization_id", "released_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_organization_id_partner_id_fkey" FOREIGN KEY ("organization_id", "partner_id") REFERENCES "channel_partners"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_organization_id_registration_id_fkey" FOREIGN KEY ("organization_id", "registration_id") REFERENCES "partner_lead_registrations"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_organization_id_booking_id_fkey" FOREIGN KEY ("organization_id", "booking_id") REFERENCES "bookings"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_organization_id_submitted_by_id_fkey" FOREIGN KEY ("organization_id", "submitted_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_organization_id_decided_by_id_fkey" FOREIGN KEY ("organization_id", "decided_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_organization_id_paid_by_id_fkey" FOREIGN KEY ("organization_id", "paid_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;



-- Business rules the database enforces whatever the application does (ADR 0039).
ALTER TABLE "organizations" ADD CONSTRAINT organizations_partner_protection CHECK (partner_protection_days BETWEEN 1 AND 730);
ALTER TABLE "channel_partners" ADD CONSTRAINT channel_partners_terms CHECK (
  (commission_type IS NULL AND commission_rate_bps IS NULL AND commission_fixed_minor IS NULL)
  OR (commission_type IS NOT NULL AND commission_type = 'PERCENT' AND commission_rate_bps IS NOT NULL AND commission_rate_bps BETWEEN 1 AND 10000 AND commission_fixed_minor IS NULL)
  OR (commission_type IS NOT NULL AND commission_type = 'FIXED' AND commission_fixed_minor IS NOT NULL AND commission_fixed_minor > 0 AND commission_rate_bps IS NULL));
-- An active partner has a RERA agent registration and commission terms.
ALTER TABLE "channel_partners" ADD CONSTRAINT channel_partners_active CHECK (status <> 'ACTIVE' OR (rera_number IS NOT NULL AND commission_type IS NOT NULL));
ALTER TABLE "channel_partners" ADD CONSTRAINT channel_partners_suspended CHECK ((status = 'SUSPENDED') = (suspend_reason IS NOT NULL));
ALTER TABLE "partner_users" ADD CONSTRAINT partner_users_email_lower CHECK (email = lower(email) AND position('@' IN email) > 1);
ALTER TABLE "partner_users" ADD CONSTRAINT partner_users_revoked CHECK ((status = 'REVOKED') = (revoked_at IS NOT NULL AND revoked_by_id IS NOT NULL));
ALTER TABLE "partner_login_codes" ADD CONSTRAINT partner_login_codes_hash CHECK (code_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE "partner_login_codes" ADD CONSTRAINT partner_login_codes_attempts CHECK (attempts BETWEEN 0 AND 5);
ALTER TABLE "partner_lead_registrations" ADD CONSTRAINT partner_registrations_window CHECK (
  (status IN ('PROTECTED', 'EXPIRED', 'RELEASED') AND protected_until IS NOT NULL AND protected_until > registered_at) OR status = 'DUPLICATE');
ALTER TABLE "partner_lead_registrations" ADD CONSTRAINT partner_registrations_by CHECK ((registered_by_id IS NULL) <> (partner_user_id IS NULL));
ALTER TABLE "partner_lead_registrations" ADD CONSTRAINT partner_registrations_released
  CHECK ((status = 'RELEASED') = (released_at IS NOT NULL AND released_by_id IS NOT NULL AND release_reason IS NOT NULL));
ALTER TABLE "partner_lead_registrations" ADD CONSTRAINT partner_registrations_terms CHECK (
  (commission_type = 'PERCENT' AND commission_rate_bps IS NOT NULL AND commission_rate_bps BETWEEN 1 AND 10000 AND commission_fixed_minor IS NULL)
  OR (commission_type = 'FIXED' AND commission_fixed_minor IS NOT NULL AND commission_fixed_minor > 0 AND commission_rate_bps IS NULL));
-- One customer is protected for at most one partner at a time, however many register at once.
CREATE UNIQUE INDEX partner_registrations_one_protected ON partner_lead_registrations (organization_id, contact_id) WHERE status = 'PROTECTED';
ALTER TABLE "partner_commissions" ADD CONSTRAINT partner_commissions_amounts CHECK (basis_minor > 0 AND computed_minor >= 0 AND amount_minor >= 0);
ALTER TABLE "partner_commissions" ADD CONSTRAINT partner_commissions_adjusted CHECK (amount_minor = computed_minor OR adjust_reason IS NOT NULL);
ALTER TABLE "partner_commissions" ADD CONSTRAINT partner_commissions_submitted
  CHECK (status NOT IN ('PENDING_APPROVAL', 'APPROVED', 'PAID') OR (submitted_by_id IS NOT NULL AND submitted_at IS NOT NULL));
-- Approved means decided by someone other than the person who sent it.
ALTER TABLE "partner_commissions" ADD CONSTRAINT partner_commissions_approved
  CHECK (status NOT IN ('APPROVED', 'PAID') OR (decided_by_id IS NOT NULL AND decided_at IS NOT NULL AND decided_by_id <> submitted_by_id));
ALTER TABLE "partner_commissions" ADD CONSTRAINT partner_commissions_paid
  CHECK ((status = 'PAID') = (paid_at IS NOT NULL AND paid_by_id IS NOT NULL AND paid_reference IS NOT NULL));
ALTER TABLE "partner_commissions" ADD CONSTRAINT partner_commissions_cancelled CHECK (status <> 'CANCELLED' OR booking_cancelled_at IS NOT NULL);

ALTER TABLE "channel_partners" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "channel_partners" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "channel_partners" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "partner_users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "partner_users" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "partner_users" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "partner_login_codes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "partner_login_codes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "partner_login_codes" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "partner_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "partner_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "partner_sessions" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "partner_lead_registrations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "partner_lead_registrations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "partner_lead_registrations" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "partner_commissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "partner_commissions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "partner_commissions" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Nothing here is ever deleted: partners are suspended, access is revoked, commissions are cancelled.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (firm_name, rera_number, contact_name, phone, email, city, pan, gstin, status, suspend_reason, commission_type, commission_rate_bps, commission_fixed_minor, notes, manager_id, updated_at, version) ON channel_partners TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (full_name, status, invited_by_id, revoked_by_id, revoked_at, last_login_at, updated_at) ON partner_users TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (attempts, used_at) ON partner_login_codes TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (revoked_at) ON partner_sessions TO reos_app';
    -- What was registered, when, by whom and on what terms never changes; merging leads may move it to the surviving customer.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (status, contact_id, lead_id, released_by_id, released_at, release_reason) ON partner_lead_registrations TO reos_app';
    -- The booking, the price it was worked out on and the computed amount never change.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (status, amount_minor, adjust_reason, submitted_by_id, submitted_at, decided_by_id, decided_at, return_reason, paid_by_id, paid_at, paid_reference, booking_cancelled_at, updated_at, version) ON partner_commissions TO reos_app';
  END IF;
END $$;
