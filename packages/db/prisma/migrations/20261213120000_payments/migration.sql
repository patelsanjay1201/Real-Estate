-- CreateEnum
CREATE TYPE "PaymentPlanStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('RECORDED', 'CONFIRMED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('BANK_TRANSFER', 'CHEQUE', 'UPI', 'CARD', 'CASH', 'LOAN_DISBURSAL', 'OTHER');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'PAID');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE 'PAYMENT_PLAN_APPROVED';
ALTER TYPE "ActivityType" ADD VALUE 'PAYMENT_RECEIVED';
ALTER TYPE "ActivityType" ADD VALUE 'PAYMENT_BOUNCED';
ALTER TYPE "ActivityType" ADD VALUE 'REFUND_APPROVED';
ALTER TYPE "ActivityType" ADD VALUE 'REFUND_PAID';

-- CreateTable
CREATE TABLE "payment_plans" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "status" "PaymentPlanStatus" NOT NULL DEFAULT 'DRAFT',
    "submitted_by_id" UUID,
    "submitted_at" TIMESTAMPTZ(3),
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "rejection_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "payment_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "installments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "due_date" DATE NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "installments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "received_on" DATE NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "status" "PaymentStatus" NOT NULL DEFAULT 'RECORDED',
    "receipt_number" INTEGER,
    "recorded_by_id" UUID NOT NULL,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "rejection_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
    "requested_by_id" UUID NOT NULL,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "rejection_reason" TEXT,
    "paid_reference" TEXT,
    "paid_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_plans_organization_id_id_key" ON "payment_plans"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_plans_organization_id_booking_id_key" ON "payment_plans"("organization_id", "booking_id");

-- CreateIndex
CREATE INDEX "installments_organization_id_due_date_idx" ON "installments"("organization_id", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "installments_organization_id_id_key" ON "installments"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "installments_organization_id_plan_id_position_key" ON "installments"("organization_id", "plan_id", "position");

-- CreateIndex
CREATE INDEX "payments_organization_id_booking_id_idx" ON "payments"("organization_id", "booking_id");

-- CreateIndex
CREATE INDEX "payments_organization_id_status_created_at_idx" ON "payments"("organization_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payments_organization_id_id_key" ON "payments"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_organization_id_receipt_number_key" ON "payments"("organization_id", "receipt_number");

-- CreateIndex
CREATE INDEX "refunds_organization_id_booking_id_idx" ON "refunds"("organization_id", "booking_id");

-- CreateIndex
CREATE INDEX "refunds_organization_id_status_idx" ON "refunds"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_organization_id_id_key" ON "refunds"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_organization_id_booking_id_fkey" FOREIGN KEY ("organization_id", "booking_id") REFERENCES "bookings"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_organization_id_submitted_by_id_fkey" FOREIGN KEY ("organization_id", "submitted_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_organization_id_decided_by_id_fkey" FOREIGN KEY ("organization_id", "decided_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "installments" ADD CONSTRAINT "installments_organization_id_plan_id_fkey" FOREIGN KEY ("organization_id", "plan_id") REFERENCES "payment_plans"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_organization_id_booking_id_fkey" FOREIGN KEY ("organization_id", "booking_id") REFERENCES "bookings"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_organization_id_recorded_by_id_fkey" FOREIGN KEY ("organization_id", "recorded_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_organization_id_decided_by_id_fkey" FOREIGN KEY ("organization_id", "decided_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_organization_id_booking_id_fkey" FOREIGN KEY ("organization_id", "booking_id") REFERENCES "bookings"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_organization_id_requested_by_id_fkey" FOREIGN KEY ("organization_id", "requested_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_organization_id_decided_by_id_fkey" FOREIGN KEY ("organization_id", "decided_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Business rules the database enforces.
ALTER TABLE "installments"
  ADD CONSTRAINT installments_amount CHECK (amount_minor > 0),
  ADD CONSTRAINT installments_position CHECK (position >= 1),
  ADD CONSTRAINT installments_name CHECK (length(btrim(name)) BETWEEN 2 AND 120);
-- A plan is approved by someone other than the person who submitted it.
ALTER TABLE "payment_plans"
  ADD CONSTRAINT payment_plans_submitted CHECK (status = 'DRAFT' OR (submitted_by_id IS NOT NULL AND submitted_at IS NOT NULL)),
  ADD CONSTRAINT payment_plans_approved CHECK ((status = 'APPROVED') = (decided_by_id IS NOT NULL AND decided_at IS NOT NULL) OR (status = 'DRAFT' AND rejection_reason IS NOT NULL)),
  ADD CONSTRAINT payment_plans_checker CHECK (decided_by_id IS NULL OR decided_by_id <> submitted_by_id);
-- A payment counts only after someone other than the recorder confirms it; only confirmed payments have receipts.
ALTER TABLE "payments"
  ADD CONSTRAINT payments_amount CHECK (amount_minor > 0),
  ADD CONSTRAINT payments_decided CHECK ((status = 'RECORDED') = (decided_by_id IS NULL AND decided_at IS NULL)),
  ADD CONSTRAINT payments_checker CHECK (decided_by_id IS NULL OR decided_by_id <> recorded_by_id),
  ADD CONSTRAINT payments_receipt CHECK ((status = 'CONFIRMED') = (receipt_number IS NOT NULL)),
  ADD CONSTRAINT payments_rejected_reason CHECK (status <> 'REJECTED' OR rejection_reason IS NOT NULL);
ALTER TABLE "refunds"
  ADD CONSTRAINT refunds_amount CHECK (amount_minor > 0),
  ADD CONSTRAINT refunds_decided CHECK ((status = 'REQUESTED') = (decided_by_id IS NULL AND decided_at IS NULL)),
  ADD CONSTRAINT refunds_checker CHECK (decided_by_id IS NULL OR decided_by_id <> requested_by_id),
  ADD CONSTRAINT refunds_paid CHECK ((status = 'PAID') = (paid_at IS NOT NULL AND paid_reference IS NOT NULL)),
  ADD CONSTRAINT refunds_rejected_reason CHECK (status <> 'REJECTED' OR rejection_reason IS NOT NULL);

ALTER TABLE "payment_plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_plans" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "payment_plans" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "installments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "installments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "installments" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "payments" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "refunds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "refunds" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "refunds" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON payment_plans TO reos_app';
    -- A draft plan's installments are replaced as a whole; approved plans are locked by the service.
    EXECUTE 'GRANT SELECT, INSERT, DELETE ON installments TO reos_app';
    -- Financial records are never deleted.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON payments TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON refunds TO reos_app';
  END IF;
END $$;

-- Installments of an approved plan can never change, whatever the application does.
CREATE FUNCTION installments_locked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM payment_plans p WHERE p.id = COALESCE(OLD.plan_id, NEW.plan_id) AND p.status <> 'DRAFT') THEN
    RAISE EXCEPTION 'installments of a submitted or approved payment plan cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER installments_locked BEFORE INSERT OR UPDATE OR DELETE ON installments FOR EACH ROW EXECUTE FUNCTION installments_locked();
