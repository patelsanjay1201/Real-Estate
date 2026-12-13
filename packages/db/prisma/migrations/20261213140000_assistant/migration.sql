-- CreateEnum
CREATE TYPE "AssistantRole" AS ENUM ('USER', 'ASSISTANT');

-- CreateEnum
CREATE TYPE "AssistantAnswerStatus" AS ENUM ('ANSWERED', 'FAILED');

-- CreateTable
CREATE TABLE "assistant_conversations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "assistant_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_messages" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "role" "AssistantRole" NOT NULL,
    "content" TEXT NOT NULL,
    "status" "AssistantAnswerStatus",
    "tool_calls" JSONB,
    "unverified" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "provider" TEXT,
    "model" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "assistant_conversations_organization_id_member_id_updated_a_idx" ON "assistant_conversations"("organization_id", "member_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "assistant_conversations_organization_id_id_key" ON "assistant_conversations"("organization_id", "id");

-- CreateIndex
CREATE INDEX "assistant_messages_organization_id_conversation_id_created__idx" ON "assistant_messages"("organization_id", "conversation_id", "created_at");

-- AddForeignKey
ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_organization_id_member_id_fkey" FOREIGN KEY ("organization_id", "member_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_organization_id_conversation_id_fkey" FOREIGN KEY ("organization_id", "conversation_id") REFERENCES "assistant_conversations"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Business rules the database enforces whatever the application does (ADR 0025).
ALTER TABLE "assistant_messages" ADD CONSTRAINT assistant_messages_status CHECK ((role = 'USER') = (status IS NULL));
ALTER TABLE "assistant_messages" ADD CONSTRAINT assistant_messages_user_plain CHECK (role = 'ASSISTANT' OR (tool_calls IS NULL AND provider IS NULL));
ALTER TABLE "assistant_messages" ADD CONSTRAINT assistant_messages_length CHECK (char_length(content) <= 20000);
ALTER TABLE "assistant_conversations" ADD CONSTRAINT assistant_conversations_title CHECK (char_length(title) BETWEEN 1 AND 120);

ALTER TABLE "assistant_conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "assistant_conversations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "assistant_conversations" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "assistant_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "assistant_messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "assistant_messages" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON assistant_conversations TO reos_app';
    -- Questions and answers are never changed or deleted by the application.
    EXECUTE 'GRANT SELECT, INSERT ON assistant_messages TO reos_app';
  END IF;
END $$;
