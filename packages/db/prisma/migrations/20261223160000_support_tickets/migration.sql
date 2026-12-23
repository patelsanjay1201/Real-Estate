-- CreateEnum
CREATE TYPE "TicketCategory" AS ENUM ('PAYMENT', 'DOCUMENTS', 'CONSTRUCTION', 'POSSESSION', 'MAINTENANCE', 'OTHER');

-- CreateEnum
CREATE TYPE "TicketPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER', 'RESOLVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "TicketAuthor" AS ENUM ('STAFF', 'CUSTOMER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "TicketMessageKind" AS ENUM ('REPLY', 'NOTE', 'RESOLUTION', 'REOPEN', 'CLOSURE');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE 'TICKET_RAISED';
ALTER TYPE "ActivityType" ADD VALUE 'TICKET_RESOLVED';
ALTER TYPE "ActivityType" ADD VALUE 'TICKET_REOPENED';
ALTER TYPE "ActivityType" ADD VALUE 'TICKET_CLOSED';

-- CreateTable
CREATE TABLE "tickets" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "contact_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "booking_id" UUID,
    "subject" TEXT NOT NULL,
    "category" "TicketCategory" NOT NULL,
    "priority" "TicketPriority" NOT NULL DEFAULT 'NORMAL',
    "status" "TicketStatus" NOT NULL DEFAULT 'OPEN',
    "assignee_id" UUID,
    "raised_by_id" UUID,
    "raised_by_account_id" UUID,
    "needs_reply" BOOLEAN NOT NULL DEFAULT false,
    "first_response_minutes" INTEGER NOT NULL,
    "resolve_minutes" INTEGER NOT NULL,
    "first_response_due_at" TIMESTAMPTZ(3),
    "first_responded_at" TIMESTAMPTZ(3),
    "resolve_from" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paused_minutes" INTEGER NOT NULL DEFAULT 0,
    "waiting_since" TIMESTAMPTZ(3),
    "resolve_due_at" TIMESTAMPTZ(3),
    "response_breached_at" TIMESTAMPTZ(3),
    "resolve_breached_at" TIMESTAMPTZ(3),
    "resolved_at" TIMESTAMPTZ(3),
    "resolved_by_id" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "reopen_count" INTEGER NOT NULL DEFAULT 0,
    "rating" INTEGER,
    "rating_comment" TEXT,
    "rated_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_messages" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "author" "TicketAuthor" NOT NULL,
    "kind" "TicketMessageKind" NOT NULL DEFAULT 'REPLY',
    "member_id" UUID,
    "account_id" UUID,
    "body" TEXT NOT NULL,
    "customer_notified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ticket_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_attachments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "storage_provider" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "scan_status" "DocumentScanStatus" NOT NULL DEFAULT 'NOT_SCANNED',
    "scan_engine" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ticket_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_category_routes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "category" "TicketCategory" NOT NULL,
    "assignee_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ticket_category_routes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_sla_targets" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "priority" "TicketPriority" NOT NULL,
    "first_response_minutes" INTEGER NOT NULL,
    "resolve_minutes" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ticket_sla_targets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tickets_organization_id_status_created_at_idx" ON "tickets"("organization_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "tickets_organization_id_assignee_id_status_idx" ON "tickets"("organization_id", "assignee_id", "status");

-- CreateIndex
CREATE INDEX "tickets_organization_id_lead_id_idx" ON "tickets"("organization_id", "lead_id");

-- CreateIndex
CREATE INDEX "tickets_organization_id_contact_id_idx" ON "tickets"("organization_id", "contact_id");

-- CreateIndex
CREATE UNIQUE INDEX "tickets_organization_id_id_key" ON "tickets"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tickets_organization_id_number_key" ON "tickets"("organization_id", "number");

-- CreateIndex
CREATE INDEX "ticket_messages_organization_id_ticket_id_created_at_idx" ON "ticket_messages"("organization_id", "ticket_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_messages_organization_id_id_key" ON "ticket_messages"("organization_id", "id");

-- CreateIndex
CREATE INDEX "ticket_attachments_organization_id_ticket_id_idx" ON "ticket_attachments"("organization_id", "ticket_id");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_attachments_organization_id_id_key" ON "ticket_attachments"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_attachments_organization_id_storage_key_key" ON "ticket_attachments"("organization_id", "storage_key");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_category_routes_organization_id_category_key" ON "ticket_category_routes"("organization_id", "category");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_sla_targets_organization_id_priority_key" ON "ticket_sla_targets"("organization_id", "priority");

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_contact_id_fkey" FOREIGN KEY ("organization_id", "contact_id") REFERENCES "contacts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_booking_id_fkey" FOREIGN KEY ("organization_id", "booking_id") REFERENCES "bookings"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_assignee_id_fkey" FOREIGN KEY ("organization_id", "assignee_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_raised_by_id_fkey" FOREIGN KEY ("organization_id", "raised_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_raised_by_account_id_fkey" FOREIGN KEY ("organization_id", "raised_by_account_id") REFERENCES "portal_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_resolved_by_id_fkey" FOREIGN KEY ("organization_id", "resolved_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_organization_id_ticket_id_fkey" FOREIGN KEY ("organization_id", "ticket_id") REFERENCES "tickets"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_organization_id_member_id_fkey" FOREIGN KEY ("organization_id", "member_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "portal_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ticket_attachments" ADD CONSTRAINT "ticket_attachments_organization_id_ticket_id_fkey" FOREIGN KEY ("organization_id", "ticket_id") REFERENCES "tickets"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ticket_attachments" ADD CONSTRAINT "ticket_attachments_organization_id_message_id_fkey" FOREIGN KEY ("organization_id", "message_id") REFERENCES "ticket_messages"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ticket_category_routes" ADD CONSTRAINT "ticket_category_routes_organization_id_assignee_id_fkey" FOREIGN KEY ("organization_id", "assignee_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;



-- Business rules the database enforces whatever the application does (ADR 0040).
ALTER TABLE "tickets" ADD CONSTRAINT tickets_text CHECK (length(subject) BETWEEN 1 AND 200 AND number > 0);
ALTER TABLE "tickets" ADD CONSTRAINT tickets_raised_by CHECK ((raised_by_id IS NULL) <> (raised_by_account_id IS NULL));
ALTER TABLE "tickets" ADD CONSTRAINT tickets_waiting CHECK ((status = 'WAITING_ON_CUSTOMER') = (waiting_since IS NOT NULL));
ALTER TABLE "tickets" ADD CONSTRAINT tickets_resolved CHECK (status <> 'RESOLVED' OR (resolved_at IS NOT NULL AND resolved_by_id IS NOT NULL));
ALTER TABLE "tickets" ADD CONSTRAINT tickets_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL));
ALTER TABLE "tickets" ADD CONSTRAINT tickets_minutes CHECK (first_response_minutes >= 0 AND resolve_minutes >= 0 AND paused_minutes >= 0 AND reopen_count >= 0);
ALTER TABLE "tickets" ADD CONSTRAINT tickets_rating CHECK (
  (rating IS NULL AND rated_at IS NULL AND rating_comment IS NULL) OR (rating IS NOT NULL AND rating BETWEEN 1 AND 5 AND rated_at IS NOT NULL AND resolved_at IS NOT NULL));
-- A message is from a member, from the customer, or from the system; notes and resolutions are only ever staff's.
ALTER TABLE "ticket_messages" ADD CONSTRAINT ticket_messages_author CHECK (
  (author = 'STAFF' AND member_id IS NOT NULL AND account_id IS NULL)
  OR (author = 'CUSTOMER' AND account_id IS NOT NULL AND member_id IS NULL AND kind IN ('REPLY', 'REOPEN'))
  OR (author = 'SYSTEM' AND member_id IS NULL AND account_id IS NULL AND kind = 'CLOSURE'));
ALTER TABLE "ticket_messages" ADD CONSTRAINT ticket_messages_body CHECK (length(body) BETWEEN 1 AND 5000);
ALTER TABLE "ticket_messages" ADD CONSTRAINT ticket_messages_note_private CHECK (kind <> 'NOTE' OR customer_notified_at IS NULL);
ALTER TABLE "ticket_attachments" ADD CONSTRAINT ticket_attachments_file CHECK (size_bytes > 0 AND sha256 ~ '^[0-9a-f]{64}$');
ALTER TABLE "ticket_sla_targets" ADD CONSTRAINT ticket_sla_targets_range CHECK (
  first_response_minutes BETWEEN 0 AND 100000 AND resolve_minutes BETWEEN 0 AND 100000
  AND (first_response_minutes = 0 OR resolve_minutes = 0 OR first_response_minutes <= resolve_minutes));

ALTER TABLE "tickets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tickets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tickets" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "ticket_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ticket_messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ticket_messages" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "ticket_attachments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ticket_attachments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ticket_attachments" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "ticket_category_routes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ticket_category_routes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ticket_category_routes" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "ticket_sla_targets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ticket_sla_targets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ticket_sla_targets" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- The job needs to know which organizations have work, without reading any of their data.
CREATE FUNCTION organizations_with_ticket_work(p_now timestamptz, p_resolved_before timestamptz) RETURNS TABLE (organization_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT DISTINCT t.organization_id FROM tickets t
    WHERE (t.status = 'RESOLVED' AND t.resolved_at <= p_resolved_before)
       OR (t.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER') AND (
            (t.first_responded_at IS NULL AND t.response_breached_at IS NULL AND t.first_response_due_at <= p_now)
            OR (t.resolve_breached_at IS NULL AND t.resolve_due_at <= p_now)));
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION organizations_with_ticket_work(timestamptz, timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Tickets are closed, never deleted; the number and who raised it never change.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (contact_id, lead_id, booking_id, subject, category, priority, status, assignee_id, needs_reply, first_response_minutes, resolve_minutes, first_response_due_at, first_responded_at, resolve_from, paused_minutes, waiting_since, resolve_due_at, response_breached_at, resolve_breached_at, resolved_at, resolved_by_id, closed_at, reopen_count, rating, rating_comment, rated_at, updated_at, version) ON tickets TO reos_app';
    -- What was said stays said: the conversation is append-only.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (customer_notified_at) ON ticket_messages TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT ON ticket_attachments TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (assignee_id, updated_at) ON ticket_category_routes TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (first_response_minutes, resolve_minutes, updated_at) ON ticket_sla_targets TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION organizations_with_ticket_work(timestamptz, timestamptz) TO reos_app';
  END IF;
END $$;
