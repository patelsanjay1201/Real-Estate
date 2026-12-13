-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('PENDING_APPROVAL', 'CONFIRMED', 'REJECTED', 'WITHDRAWN', 'CANCELLED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE 'BOOKING_REQUESTED';
ALTER TYPE "ActivityType" ADD VALUE 'BOOKING_APPROVED';
ALTER TYPE "ActivityType" ADD VALUE 'BOOKING_REJECTED';
ALTER TYPE "ActivityType" ADD VALUE 'BOOKING_WITHDRAWN';
ALTER TYPE "ActivityType" ADD VALUE 'BOOKING_CANCELLATION_REQUESTED';
ALTER TYPE "ActivityType" ADD VALUE 'BOOKING_CANCELLATION_REJECTED';
ALTER TYPE "ActivityType" ADD VALUE 'BOOKING_CANCELLED';

-- AlterEnum
ALTER TYPE "UnitStatus" ADD VALUE 'RESERVED';

-- CreateTable
CREATE TABLE "bookings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "lead_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "status" "BookingStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "list_price_minor" BIGINT NOT NULL,
    "agreed_price_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "notes" TEXT,
    "previous_stage_key" TEXT,
    "hold_id" UUID,
    "requested_by_id" UUID NOT NULL,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "rejection_reason" TEXT,
    "cancel_requested_by_id" UUID,
    "cancel_requested_at" TIMESTAMPTZ(3),
    "cancel_reason" TEXT,
    "cancel_decided_by_id" UUID,
    "cancel_decided_at" TIMESTAMPTZ(3),
    "cancel_rejection_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bookings_organization_id_status_created_at_idx" ON "bookings"("organization_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "bookings_organization_id_lead_id_idx" ON "bookings"("organization_id", "lead_id");

-- CreateIndex
CREATE INDEX "bookings_organization_id_unit_id_idx" ON "bookings"("organization_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_organization_id_id_key" ON "bookings"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_organization_id_number_key" ON "bookings"("organization_id", "number");

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_organization_id_unit_id_fkey" FOREIGN KEY ("organization_id", "unit_id") REFERENCES "units"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_organization_id_requested_by_id_fkey" FOREIGN KEY ("organization_id", "requested_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_organization_id_decided_by_id_fkey" FOREIGN KEY ("organization_id", "decided_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Milestone 4.2: no double booking. A unit carries at most one pending or confirmed booking, whatever
-- the application does; the booking service also locks the unit row first.
CREATE UNIQUE INDEX "bookings_one_active_per_unit" ON "bookings"("unit_id") WHERE status IN ('PENDING_APPROVAL', 'CONFIRMED');
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_prices_positive" CHECK (list_price_minor > 0 AND agreed_price_minor > 0);
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_number_positive" CHECK (number > 0);
-- Maker-checker in the database too: nobody decides their own booking or their own cancellation request.
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_decider_not_requester" CHECK (decided_by_id IS NULL OR decided_by_id <> requested_by_id);
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_cancel_decider_not_requester" CHECK (cancel_decided_by_id IS NULL OR cancel_decided_by_id <> cancel_requested_by_id);
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_decided" CHECK ((status IN ('CONFIRMED', 'REJECTED', 'CANCELLED')) = (decided_by_id IS NOT NULL));
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_rejected_has_reason" CHECK (status <> 'REJECTED' OR rejection_reason IS NOT NULL);
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_cancelled_approved" CHECK (status <> 'CANCELLED' OR (cancel_decided_by_id IS NOT NULL AND cancel_reason IS NOT NULL));

-- Row-level security (see ADR 0004).
ALTER TABLE "bookings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bookings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "bookings" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Bookings are never deleted, only rejected, withdrawn or cancelled.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON bookings TO reos_app';
  END IF;
END $$;
