-- AlterEnum
ALTER TYPE "IntakeKind" ADD VALUE 'EMAIL';

-- AlterTable
ALTER TABLE "intake_sources" ADD COLUMN     "allowed_senders" TEXT[] DEFAULT ARRAY[]::TEXT[];
