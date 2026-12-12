-- CreateEnum
CREATE TYPE "AssignmentMethod" AS ENUM ('ROUND_ROBIN', 'LEAST_LOADED');

-- CreateTable
CREATE TABLE "assignment_rules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sources" "LeadSource"[],
    "project_id" UUID,
    "method" "AssignmentMethod" NOT NULL,
    "last_member_id" UUID,
    "assigned_count" INTEGER NOT NULL DEFAULT 0,
    "last_assigned_at" TIMESTAMPTZ(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "assignment_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assignment_rule_members" (
    "organization_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "assignment_rule_members_pkey" PRIMARY KEY ("rule_id","membership_id")
);

-- CreateIndex
CREATE INDEX "assignment_rules_organization_id_position_idx" ON "assignment_rules"("organization_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "assignment_rules_organization_id_id_key" ON "assignment_rules"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "assignment_rules_organization_id_name_key" ON "assignment_rules"("organization_id", "name");

-- CreateIndex
CREATE INDEX "assignment_rule_members_organization_id_membership_id_idx" ON "assignment_rule_members"("organization_id", "membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "assignment_rule_members_rule_id_position_key" ON "assignment_rule_members"("rule_id", "position");

-- AddForeignKey
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignment_rule_members" ADD CONSTRAINT "assignment_rule_members_organization_id_rule_id_fkey" FOREIGN KEY ("organization_id", "rule_id") REFERENCES "assignment_rules"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignment_rule_members" ADD CONSTRAINT "assignment_rule_members_organization_id_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Sanity checks that hold whatever the application does.
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_name_not_blank" CHECK (length(btrim(name)) > 0);
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_counts" CHECK (position >= 0 AND assigned_count >= 0);
ALTER TABLE "assignment_rule_members" ADD CONSTRAINT "assignment_rule_members_position" CHECK (position >= 0);

-- Row-level security (see ADR 0004).
ALTER TABLE "assignment_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "assignment_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "assignment_rules" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());
ALTER TABLE "assignment_rule_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "assignment_rule_members" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "assignment_rule_members" USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON assignment_rules TO reos_app';
    -- A rule's pool is replaced as a whole when the rule is edited.
    EXECUTE 'GRANT SELECT, INSERT, DELETE ON assignment_rule_members TO reos_app';
  END IF;
END $$;
