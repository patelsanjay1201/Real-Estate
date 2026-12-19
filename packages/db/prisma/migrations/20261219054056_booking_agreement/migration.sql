-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE 'AGREEMENT_SENT';
ALTER TYPE "ActivityType" ADD VALUE 'AGREEMENT_SIGNED';
ALTER TYPE "ActivityType" ADD VALUE 'AGREEMENT_CONFIRMED';
ALTER TYPE "ActivityType" ADD VALUE 'AGREEMENT_RETURNED';

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "agreement_confirmed_at" TIMESTAMPTZ(3),
ADD COLUMN     "agreement_confirmed_by_id" UUID,
ADD COLUMN     "agreement_registration_ref" TEXT,
ADD COLUMN     "agreement_return_reason" TEXT,
ADD COLUMN     "agreement_sent_at" TIMESTAMPTZ(3),
ADD COLUMN     "agreement_sent_by_id" UUID,
ADD COLUMN     "agreement_signed_at" TIMESTAMPTZ(3),
ADD COLUMN     "agreement_signed_by_id" UUID,
ADD COLUMN     "agreement_signed_on" DATE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_organization_id_agreement_sent_by_id_fkey" FOREIGN KEY ("organization_id", "agreement_sent_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_organization_id_agreement_signed_by_id_fkey" FOREIGN KEY ("organization_id", "agreement_signed_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_organization_id_agreement_confirmed_by_id_fkey" FOREIGN KEY ("organization_id", "agreement_confirmed_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
