-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "follow_up_call_minutes" INTEGER NOT NULL DEFAULT 240,
ADD COLUMN     "follow_up_reply_minutes" INTEGER NOT NULL DEFAULT 60;


-- Milestone 3.5: same bounds as the response SLA settings.
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_follow_up_minutes" CHECK (follow_up_reply_minutes BETWEEN 0 AND 10080 AND follow_up_call_minutes BETWEEN 0 AND 10080);
