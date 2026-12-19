-- Two-step sign-in methods chosen per organization: authenticator app, email code, SMS/WhatsApp code.
-- CreateEnum
CREATE TYPE "MfaMethod" AS ENUM ('TOTP', 'EMAIL', 'SMS');

-- CreateEnum
CREATE TYPE "MfaCodePurpose" AS ENUM ('LOGIN', 'SETUP');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "mfa_methods" "MfaMethod"[] DEFAULT ARRAY['TOTP', 'EMAIL']::"MfaMethod"[],
ADD COLUMN     "mfa_policy_customized" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mfa_required_roles" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "mfa_email_enabled_at" TIMESTAMPTZ(3),
ADD COLUMN     "mfa_phone" TEXT,
ADD COLUMN     "mfa_phone_enabled_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "mfa_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "channel" "MfaMethod" NOT NULL,
    "purpose" "MfaCodePurpose" NOT NULL,
    "target" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mfa_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mfa_codes_user_id_created_at_idx" ON "mfa_codes"("user_id", "created_at");

-- AddForeignKey
ALTER TABLE "mfa_codes" ADD CONSTRAINT "mfa_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Global table (login identity, like users): no tenant column, so no RLS policy.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON mfa_codes TO reos_app';
  ELSE
    RAISE NOTICE 'role reos_app not found: grants skipped';
  END IF;
END $$;

-- At least one method per organization.
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_mfa_methods_not_empty" CHECK (cardinality(mfa_methods) >= 1);
