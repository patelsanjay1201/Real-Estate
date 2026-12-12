-- CreateEnum
CREATE TYPE "MessageChannel" AS ENUM ('WHATSAPP');

-- CreateEnum
CREATE TYPE "MessageDirection" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('RECEIVED', 'SENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED');

-- AlterEnum


ALTER TYPE "ActivityType" ADD VALUE 'MESSAGE_RECEIVED';
ALTER TYPE "ActivityType" ADD VALUE 'MESSAGE_SENT';

-- AlterEnum
ALTER TYPE "IntakeKind" ADD VALUE 'WHATSAPP';

-- AlterTable
ALTER TABLE "intake_sources" ADD COLUMN     "whatsapp_display_phone" TEXT,
ADD COLUMN     "whatsapp_phone_number_id" TEXT;

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "lead_id" UUID,
    "channel" "MessageChannel" NOT NULL,
    "direction" "MessageDirection" NOT NULL,
    "provider_message_id" TEXT,
    "type" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "MessageStatus" NOT NULL,
    "error" TEXT,
    "sent_by_id" UUID,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "messages_organization_id_contact_id_at_idx" ON "messages"("organization_id", "contact_id", "at");

-- CreateIndex
CREATE INDEX "messages_organization_id_lead_id_at_idx" ON "messages"("organization_id", "lead_id", "at");

-- CreateIndex
CREATE UNIQUE INDEX "messages_organization_id_source_id_provider_message_id_key" ON "messages"("organization_id", "source_id", "provider_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "intake_sources_whatsapp_phone_number_id_key" ON "intake_sources"("whatsapp_phone_number_id");

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_organization_id_source_id_fkey" FOREIGN KEY ("organization_id", "source_id") REFERENCES "intake_sources"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_organization_id_contact_id_fkey" FOREIGN KEY ("organization_id", "contact_id") REFERENCES "contacts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_organization_id_sent_by_id_fkey" FOREIGN KEY ("organization_id", "sent_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Sanity checks that hold whatever the application does.
ALTER TABLE "messages" ADD CONSTRAINT "messages_direction_status" CHECK ((direction = 'IN') = (status = 'RECEIVED'));
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_only_outgoing" CHECK (sent_by_id IS NULL OR direction = 'OUT');
ALTER TABLE "intake_sources" ADD CONSTRAINT "intake_sources_whatsapp_number_format" CHECK (whatsapp_phone_number_id IS NULL OR whatsapp_phone_number_id ~ '^[0-9]{1,30}$');

-- Row-level security (see ADR 0004).
ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "messages" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- WhatsApp's webhook names a phone number id, not an organization. This turns it into the one source
-- that holds that number (unique across the platform), and nothing else (ADR 0014).
CREATE FUNCTION intake_source_for_whatsapp_number(p_phone_number_id text) RETURNS TABLE (organization_id uuid, source_id uuid, active boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT s.organization_id, s.id, s.active FROM intake_sources s
    WHERE s.whatsapp_phone_number_id = p_phone_number_id AND s.kind::text = 'WHATSAPP';
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION intake_source_for_whatsapp_number(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Messages are kept: no DELETE.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON messages TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION intake_source_for_whatsapp_number(text) TO reos_app';
  END IF;
END $$;
