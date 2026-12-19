-- CreateEnum
CREATE TYPE "StepRequirement" AS ENUM ('NONE', 'VERIFIED_DOCUMENT', 'APPROVED_PAYMENT_PLAN');

-- AlterTable
ALTER TABLE "onboarding_step_templates" ADD COLUMN     "requirement" "StepRequirement" NOT NULL DEFAULT 'NONE';

-- AlterTable
ALTER TABLE "onboarding_steps" ADD COLUMN     "requirement" "StepRequirement" NOT NULL DEFAULT 'NONE';

-- The default checklist's document and payment-plan steps get their requirement, in templates and in
-- steps not finished yet (fix list F-11, F-23). Renamed or custom steps are left for each organization.
UPDATE "onboarding_step_templates" SET "requirement" = 'VERIFIED_DOCUMENT'
  WHERE name IN ('Collect KYC documents', 'Collect photographs of the applicants', 'Booking application form signed');
UPDATE "onboarding_step_templates" SET "requirement" = 'APPROVED_PAYMENT_PLAN' WHERE name = 'Share the payment plan';
UPDATE "onboarding_steps" SET "requirement" = 'VERIFIED_DOCUMENT'
  WHERE status = 'PENDING' AND name IN ('Collect KYC documents', 'Collect photographs of the applicants', 'Booking application form signed');
UPDATE "onboarding_steps" SET "requirement" = 'APPROVED_PAYMENT_PLAN' WHERE status = 'PENDING' AND name = 'Share the payment plan';
