-- CreateEnum
CREATE TYPE "BudgetType" AS ENUM ('DAILY', 'LIFETIME');

-- CreateEnum
CREATE TYPE "BudgetKind" AS ENUM ('REQUEST', 'REDUCTION');

-- CreateEnum
CREATE TYPE "BudgetStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'SENT_BACK', 'WITHDRAWN', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "SpendSource" AS ENUM ('MANUAL', 'META', 'GOOGLE');

-- CreateTable
CREATE TABLE "campaign_budgets" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "kind" "BudgetKind" NOT NULL,
    "type" "BudgetType" NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "requested_daily_minor" BIGINT,
    "requested_total_minor" BIGINT NOT NULL,
    "carried_minor" BIGINT NOT NULL DEFAULT 0,
    "approved_daily_minor" BIGINT,
    "approved_total_minor" BIGINT,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "split" JSONB,
    "status" "BudgetStatus" NOT NULL,
    "request_note" TEXT,
    "requested_by_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rule_snapshot" JSONB,
    "routing" JSONB,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "decision_basis" JSONB,
    "apply_due_at" TIMESTAMPTZ(3),
    "applied_at" TIMESTAMPTZ(3),
    "applied_by_id" UUID,
    "superseded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "campaign_budgets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_spend" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "spend_date" DATE NOT NULL,
    "source" "SpendSource" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "note" TEXT,
    "entered_by_id" UUID,
    "synced_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "campaign_spend_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "budget_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "thresholds" INTEGER[],
    "daily_over_plan_percent" INTEGER NOT NULL DEFAULT 20,
    "safety_buffer_percent" INTEGER NOT NULL DEFAULT 5,
    "auto_pause" BOOLEAN NOT NULL DEFAULT false,
    "apply_within_minutes" INTEGER NOT NULL DEFAULT 60,
    "notify_approvers" BOOLEAN NOT NULL DEFAULT true,
    "email" BOOLEAN NOT NULL DEFAULT true,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "budget_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "budget_alerts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "budget_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "budget_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "campaign_budgets_organization_id_status_idx" ON "campaign_budgets"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_budgets_organization_id_id_key" ON "campaign_budgets"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_budgets_organization_id_campaign_id_number_key" ON "campaign_budgets"("organization_id", "campaign_id", "number");

-- CreateIndex
CREATE INDEX "campaign_spend_organization_id_spend_date_idx" ON "campaign_spend"("organization_id", "spend_date");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_spend_organization_id_id_key" ON "campaign_spend"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_spend_organization_id_campaign_id_spend_date_sourc_key" ON "campaign_spend"("organization_id", "campaign_id", "spend_date", "source");

-- CreateIndex
CREATE UNIQUE INDEX "budget_settings_organization_id_key" ON "budget_settings"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "budget_settings_organization_id_id_key" ON "budget_settings"("organization_id", "id");

-- CreateIndex
CREATE INDEX "budget_alerts_organization_id_campaign_id_idx" ON "budget_alerts"("organization_id", "campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "budget_alerts_organization_id_id_key" ON "budget_alerts"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "budget_alerts_organization_id_budget_id_key_key" ON "budget_alerts"("organization_id", "budget_id", "key");

-- AddForeignKey
ALTER TABLE "campaign_budgets" ADD CONSTRAINT "campaign_budgets_organization_id_campaign_id_fkey" FOREIGN KEY ("organization_id", "campaign_id") REFERENCES "campaigns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaign_budgets" ADD CONSTRAINT "campaign_budgets_organization_id_requested_by_id_fkey" FOREIGN KEY ("organization_id", "requested_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaign_budgets" ADD CONSTRAINT "campaign_budgets_organization_id_decided_by_id_fkey" FOREIGN KEY ("organization_id", "decided_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaign_spend" ADD CONSTRAINT "campaign_spend_organization_id_campaign_id_fkey" FOREIGN KEY ("organization_id", "campaign_id") REFERENCES "campaigns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaign_spend" ADD CONSTRAINT "campaign_spend_organization_id_entered_by_id_fkey" FOREIGN KEY ("organization_id", "entered_by_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "budget_alerts" ADD CONSTRAINT "budget_alerts_organization_id_campaign_id_fkey" FOREIGN KEY ("organization_id", "campaign_id") REFERENCES "campaigns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "budget_alerts" ADD CONSTRAINT "budget_alerts_organization_id_budget_id_fkey" FOREIGN KEY ("organization_id", "budget_id") REFERENCES "campaign_budgets"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Business rules the database enforces whatever the application does (ADR 0036).
ALTER TABLE "campaign_budgets" ADD CONSTRAINT campaign_budgets_amounts
  CHECK (number >= 1
         AND currency ~ '^[A-Z]{3}$'
         AND requested_total_minor > 0
         AND carried_minor >= 0 AND carried_minor <= requested_total_minor
         AND (approved_total_minor IS NULL OR (approved_total_minor > 0 AND approved_total_minor <= requested_total_minor))
         AND end_date >= start_date
         AND version >= 0);
-- A daily budget has a daily amount (and its approved one once approved); a lifetime budget has none.
ALTER TABLE "campaign_budgets" ADD CONSTRAINT campaign_budgets_type
  CHECK ((type = 'DAILY' AND requested_daily_minor > 0
          AND (approved_daily_minor IS NULL) = (approved_total_minor IS NULL)
          AND (approved_daily_minor IS NULL OR approved_daily_minor <= requested_daily_minor))
      OR (type = 'LIFETIME' AND requested_daily_minor IS NULL AND approved_daily_minor IS NULL));
-- Maker-checker: whoever asked never decides.
ALTER TABLE "campaign_budgets" ADD CONSTRAINT campaign_budgets_decider_not_requester
  CHECK (decided_by_id IS NULL OR decided_by_id <> requested_by_id);
-- A request is approved only by someone, with the approved amounts and the rule they relied on.
ALTER TABLE "campaign_budgets" ADD CONSTRAINT campaign_budgets_request_decision
  CHECK (kind <> 'REQUEST'
         OR (status = 'REQUESTED' AND decided_by_id IS NULL AND approved_total_minor IS NULL)
         OR (status = 'WITHDRAWN' AND decided_by_id IS NULL AND approved_total_minor IS NULL)
         OR (status IN ('REJECTED', 'SENT_BACK') AND decided_by_id IS NOT NULL AND decided_at IS NOT NULL AND approved_total_minor IS NULL
             AND decision_note IS NOT NULL)
         OR (status IN ('APPROVED', 'SUPERSEDED') AND decided_by_id IS NOT NULL AND decided_at IS NOT NULL
             AND approved_total_minor IS NOT NULL AND decision_basis IS NOT NULL AND rule_snapshot IS NOT NULL));
-- A reduction applies at once at the amounts asked, and must be applied on the platform by a deadline.
ALTER TABLE "campaign_budgets" ADD CONSTRAINT campaign_budgets_reduction
  CHECK (kind <> 'REDUCTION'
         OR (status IN ('APPROVED', 'SUPERSEDED') AND decided_by_id IS NULL
             AND approved_total_minor = requested_total_minor
             AND approved_daily_minor IS NOT DISTINCT FROM requested_daily_minor
             AND apply_due_at IS NOT NULL));
ALTER TABLE "campaign_budgets" ADD CONSTRAINT campaign_budgets_applied
  CHECK ((applied_at IS NULL) = (applied_by_id IS NULL) AND (applied_at IS NULL OR kind = 'REDUCTION'));
ALTER TABLE "campaign_budgets" ADD CONSTRAINT campaign_budgets_superseded
  CHECK ((status = 'SUPERSEDED') = (superseded_at IS NOT NULL));
ALTER TABLE "campaign_budgets" ADD CONSTRAINT campaign_budgets_text
  CHECK ((request_note IS NULL OR length(request_note) <= 1000) AND (decision_note IS NULL OR length(btrim(decision_note)) BETWEEN 1 AND 1000));
-- One budget in force and one request waiting per campaign, at most.
CREATE UNIQUE INDEX campaign_budgets_one_approved ON campaign_budgets (organization_id, campaign_id) WHERE status = 'APPROVED';
CREATE UNIQUE INDEX campaign_budgets_one_waiting ON campaign_budgets (organization_id, campaign_id) WHERE status = 'REQUESTED';
CREATE INDEX campaign_budgets_apply_due ON campaign_budgets (apply_due_at) WHERE applied_at IS NULL AND kind = 'REDUCTION' AND status = 'APPROVED';

-- A version moves only forward: a request is decided or withdrawn once, and an approved version is only superseded.
CREATE FUNCTION campaign_budgets_status_moves() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'REQUESTED' AND NEW.status IN ('APPROVED', 'REJECTED', 'SENT_BACK', 'WITHDRAWN'))
    OR (OLD.status = 'APPROVED' AND NEW.status = 'SUPERSEDED')) THEN
    RAISE EXCEPTION 'A budget cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'REQUESTED' AND (NEW.decided_by_id IS DISTINCT FROM OLD.decided_by_id
       OR NEW.approved_total_minor IS DISTINCT FROM OLD.approved_total_minor
       OR NEW.approved_daily_minor IS DISTINCT FROM OLD.approved_daily_minor) THEN
    RAISE EXCEPTION 'A decided budget cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER campaign_budgets_status_moves BEFORE UPDATE ON campaign_budgets
  FOR EACH ROW EXECUTE FUNCTION campaign_budgets_status_moves();

ALTER TABLE "campaign_spend" ADD CONSTRAINT campaign_spend_values
  CHECK (amount_minor >= 0 AND currency ~ '^[A-Z]{3}$' AND version >= 0
         AND (note IS NULL OR length(note) <= 500)
         AND ((source = 'MANUAL') = (synced_at IS NULL))
         AND (source <> 'MANUAL' OR entered_by_id IS NOT NULL));
ALTER TABLE "budget_settings" ADD CONSTRAINT budget_settings_values
  CHECK (cardinality(thresholds) BETWEEN 1 AND 5
         AND 1 <= ALL (thresholds) AND 200 >= ALL (thresholds)
         AND daily_over_plan_percent BETWEEN 1 AND 1000
         AND safety_buffer_percent BETWEEN 0 AND 50
         AND apply_within_minutes BETWEEN 5 AND 1440
         AND version >= 0);
ALTER TABLE "budget_alerts" ADD CONSTRAINT budget_alerts_key
  CHECK (key ~ '^(threshold:[0-9]{1,3}|buffer|over_limit|not_applied|daily:[0-9]{4}-[0-9]{2}-[0-9]{2})$' AND length(title) BETWEEN 1 AND 200);

-- Budgets, spend and alerts are tenant data like everything else.
ALTER TABLE "campaign_budgets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "campaign_budgets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "campaign_budgets" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "campaign_spend" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "campaign_spend" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "campaign_spend" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "budget_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "budget_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "budget_settings" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "budget_alerts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "budget_alerts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "budget_alerts" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- The budget job finds organizations with a budget in force or a lowered budget past its deadline, without seeing any rows.
CREATE FUNCTION organizations_with_budget_work(p_now timestamptz) RETURNS TABLE (organization_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.rls_bypass', 'on', true);
  RETURN QUERY SELECT DISTINCT b.organization_id FROM campaign_budgets b
    WHERE b.status = 'APPROVED' AND (b.end_date >= (p_now - interval '2 days')::date
                                     OR (b.kind = 'REDUCTION' AND b.applied_at IS NULL AND b.apply_due_at <= p_now));
  PERFORM set_config('app.rls_bypass', '', true);
END $$;
REVOKE ALL ON FUNCTION organizations_with_budget_work(timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    -- Versions are never deleted, and what was asked never changes; only the decision and its follow-up are written.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (status, approved_daily_minor, approved_total_minor, decided_by_id, decided_at, decision_note, decision_basis, applied_at, applied_by_id, superseded_at, updated_at, version) ON campaign_budgets TO reos_app';
    -- A day''s figure is replaced, never deleted (a wrong day is corrected to zero); the audit log keeps every value.
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (amount_minor, currency, note, entered_by_id, synced_at, updated_at, version) ON campaign_spend TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE (thresholds, daily_over_plan_percent, safety_buffer_percent, auto_pause, apply_within_minutes, notify_approvers, email, updated_by_id, updated_at, version) ON budget_settings TO reos_app';
    -- Alerts are a record of what was raised: append-only.
    EXECUTE 'GRANT SELECT, INSERT ON budget_alerts TO reos_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION organizations_with_budget_work(timestamptz) TO reos_app';
  END IF;
END $$;
