-- CreateEnum
CREATE TYPE "SocialPostStatus" AS ENUM ('DRAFT', 'WAITING_APPROVAL', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'PARTLY_PUBLISHED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SocialTargetStatus" AS ENUM ('WAITING', 'QUEUED', 'PUBLISHING', 'PUBLISHED', 'FAILED', 'HELD', 'CHECK_NEEDED', 'CANCELLED');

-- CreateTable
CREATE TABLE "social_posts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID,
    "campaign_id" UUID,
    "festival_id" UUID,
    "caption" TEXT NOT NULL,
    "caption_facebook" TEXT,
    "caption_instagram" TEXT,
    "hashtags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "scheduled_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "SocialPostStatus" NOT NULL DEFAULT 'DRAFT',
    "needs_approval" BOOLEAN NOT NULL DEFAULT true,
    "offer_detected" BOOLEAN NOT NULL DEFAULT false,
    "author_id" UUID NOT NULL,
    "submitted_by_id" UUID,
    "submitted_at" TIMESTAMPTZ(3),
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "rule_snapshot" JSONB,
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "social_posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_post_media" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "media_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "social_post_media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_post_targets" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "platform" "SocialPlatform" NOT NULL,
    "status" "SocialTargetStatus" NOT NULL DEFAULT 'WAITING',
    "idempotency_key" UUID NOT NULL,
    "meta_container_id" TEXT,
    "meta_child_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "meta_post_id" TEXT,
    "permalink" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3),
    "lease_until" TIMESTAMPTZ(3),
    "lease_token" UUID,
    "attempt_started_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "published_at" TIMESTAMPTZ(3),
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "marked_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "social_post_targets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "social_posts_organization_id_scheduled_at_idx" ON "social_posts"("organization_id", "scheduled_at");

-- CreateIndex
CREATE INDEX "social_posts_organization_id_status_idx" ON "social_posts"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "social_posts_organization_id_id_key" ON "social_posts"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "social_post_media_organization_id_id_key" ON "social_post_media"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "social_post_media_organization_id_post_id_position_key" ON "social_post_media"("organization_id", "post_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "social_post_media_organization_id_post_id_media_id_key" ON "social_post_media"("organization_id", "post_id", "media_id");

-- CreateIndex
CREATE INDEX "social_post_targets_organization_id_status_next_attempt_at_idx" ON "social_post_targets"("organization_id", "status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "social_post_targets_organization_id_id_key" ON "social_post_targets"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "social_post_targets_organization_id_post_id_account_id_key" ON "social_post_targets"("organization_id", "post_id", "account_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_post_targets_organization_id_idempotency_key_key" ON "social_post_targets"("organization_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_organization_id_campaign_id_fkey" FOREIGN KEY ("organization_id", "campaign_id") REFERENCES "campaigns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_organization_id_festival_id_fkey" FOREIGN KEY ("organization_id", "festival_id") REFERENCES "festival_days"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_organization_id_author_id_fkey" FOREIGN KEY ("organization_id", "author_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_organization_id_submitted_by_id_fkey" FOREIGN KEY ("organization_id", "submitted_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_organization_id_decided_by_id_fkey" FOREIGN KEY ("organization_id", "decided_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_post_media" ADD CONSTRAINT "social_post_media_organization_id_post_id_fkey" FOREIGN KEY ("organization_id", "post_id") REFERENCES "social_posts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_post_media" ADD CONSTRAINT "social_post_media_organization_id_media_id_fkey" FOREIGN KEY ("organization_id", "media_id") REFERENCES "media_assets"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_post_targets" ADD CONSTRAINT "social_post_targets_organization_id_post_id_fkey" FOREIGN KEY ("organization_id", "post_id") REFERENCES "social_posts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "social_post_targets" ADD CONSTRAINT "social_post_targets_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Business rules the database enforces whatever the application does (ADR 0035).
ALTER TABLE "social_posts" ADD CONSTRAINT social_posts_text
  CHECK (length(btrim(caption)) BETWEEN 1 AND 5000
         AND (caption_facebook IS NULL OR length(btrim(caption_facebook)) BETWEEN 1 AND 5000)
         AND (caption_instagram IS NULL OR length(btrim(caption_instagram)) BETWEEN 1 AND 2200)
         AND cardinality(hashtags) <= 30
         AND (decision_note IS NULL OR length(decision_note) <= 1000)
         AND version >= 0);
-- Two-person approval: whoever decides is neither the author nor whoever last submitted or changed it.
ALTER TABLE "social_posts" ADD CONSTRAINT social_posts_decider_not_author
  CHECK (decided_by_id IS NULL OR (decided_by_id <> author_id AND decided_by_id IS DISTINCT FROM submitted_by_id));
-- A post with a price, discount or offer always needs approval, and nothing that needs approval goes out without it.
ALTER TABLE "social_posts" ADD CONSTRAINT social_posts_offer_needs_approval CHECK (NOT offer_detected OR needs_approval);
ALTER TABLE "social_posts" ADD CONSTRAINT social_posts_approved_before_publishing
  CHECK (status IN ('DRAFT', 'WAITING_APPROVAL', 'CANCELLED') OR NOT needs_approval OR decided_by_id IS NOT NULL);
ALTER TABLE "social_posts" ADD CONSTRAINT social_posts_submitted
  CHECK (status IN ('DRAFT', 'CANCELLED') OR submitted_by_id IS NOT NULL);
ALTER TABLE "social_post_media" ADD CONSTRAINT social_post_media_position CHECK (position BETWEEN 0 AND 9);
ALTER TABLE "social_post_targets" ADD CONSTRAINT social_post_targets_values
  CHECK (attempts >= 0
         AND (last_error IS NULL OR length(last_error) <= 500)
         AND (permalink IS NULL OR (permalink ~* '^https://' AND length(permalink) <= 1000))
         AND cardinality(meta_child_ids) <= 10);
-- Published means Meta gave a post id, or a person posted it by hand and gave its link.
ALTER TABLE "social_post_targets" ADD CONSTRAINT social_post_targets_published
  CHECK (status <> 'PUBLISHED' OR (published_at IS NOT NULL AND (meta_post_id IS NOT NULL OR (manual AND permalink IS NOT NULL AND marked_by_id IS NOT NULL))));
ALTER TABLE "social_post_targets" ADD CONSTRAINT social_post_targets_lease
  CHECK (status <> 'PUBLISHING' OR (lease_until IS NOT NULL AND lease_token IS NOT NULL));

-- Tenant data like everything else.
ALTER TABLE "social_posts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_posts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_posts" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "social_post_media" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_post_media" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_post_media" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "social_post_targets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_post_targets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_post_targets" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- The publisher finds organizations with due targets (or a lapsed lease) without seeing any rows.
CREATE FUNCTION organizations_with_social_due(p_now timestamptz) RETURNS TABLE (organization_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT DISTINCT t.organization_id FROM social_post_targets t
    WHERE (t.status = 'QUEUED' AND t.next_attempt_at <= p_now) OR (t.status = 'PUBLISHING' AND t.lease_until <= p_now);
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION organizations_with_social_due(timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Posts are cancelled, never deleted; the author never changes.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (project_id, campaign_id, festival_id, caption, caption_facebook, caption_instagram, hashtags, scheduled_at, status, needs_approval, offer_detected, submitted_by_id, submitted_at, decided_by_id, decided_at, decision_note, rule_snapshot, cancelled_at, updated_at, version) ON social_posts TO reos_app';
    -- The images and accounts of a post are replaced while it is being prepared.
    EXECUTE 'GRANT SELECT, INSERT, DELETE ON social_post_media TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, DELETE, UPDATE (status, meta_container_id, meta_child_ids, meta_post_id, permalink, attempts, next_attempt_at, lease_until, lease_token, attempt_started_at, last_error, published_at, manual, marked_by_id, updated_at) ON social_post_targets TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION organizations_with_social_due(timestamptz) TO reos_app';
  END IF;
END $$;
