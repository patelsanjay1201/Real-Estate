-- AlterEnum
ALTER TYPE "ActivityType" ADD VALUE 'MERGED';

-- AlterTable
ALTER TABLE "contacts" ADD COLUMN     "merged_into_id" UUID;

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "merged_into_id" UUID;

-- CreateIndex
CREATE INDEX "leads_organization_id_merged_into_id_idx" ON "leads"("organization_id", "merged_into_id");

-- AddForeignKey
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_organization_id_merged_into_id_fkey" FOREIGN KEY ("organization_id", "merged_into_id") REFERENCES "contacts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_organization_id_merged_into_id_fkey" FOREIGN KEY ("organization_id", "merged_into_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Sanity checks that hold whatever the application does.
ALTER TABLE "leads" ADD CONSTRAINT "leads_not_merged_into_self" CHECK (merged_into_id IS NULL OR merged_into_id <> id);
ALTER TABLE "leads" ADD CONSTRAINT "leads_merged_is_closed" CHECK (merged_into_id IS NULL OR closed_at IS NOT NULL);
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_not_merged_into_self" CHECK (merged_into_id IS NULL OR merged_into_id <> id);
