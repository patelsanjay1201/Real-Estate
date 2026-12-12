-- Row-level security: second line of defence behind the application's tenant filter.
-- The application connects as the non-owner role "reos_app" and sets, per transaction:
--   app.org_id      active organization (uuid)
--   app.user_id     authenticated user (uuid), lets a user list their own memberships at login
--   app.rls_bypass  'on' only for audited platform operations (organization bootstrap, platform admin)
-- See docs/adr/0004-tenant-isolation.md

CREATE OR REPLACE FUNCTION app_current_org() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.org_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app_current_user() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app_rls_bypass() RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.rls_bypass', true), '') = 'on' $$;

-- Organizations: a session sees its active organization, plus (read only) the
-- organizations the current user belongs to, for login and the organization switcher.
ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "organizations"
  USING (id = app_current_org() OR app_rls_bypass())
  WITH CHECK (id = app_current_org() OR app_rls_bypass());
CREATE POLICY member_read ON "organizations" FOR SELECT
  USING (EXISTS (SELECT 1 FROM memberships m WHERE m.organization_id = organizations.id AND m.user_id = app_current_user()));

-- Plain tenant-owned tables.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['companies','branches','departments','teams','team_members','roles','role_permissions','membership_roles']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass())', t);
  END LOOP;
END $$;

-- Memberships: also readable by the member themself (organization switcher, login).
ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "memberships"
  USING (organization_id = app_current_org() OR user_id = app_current_user() OR app_rls_bypass())
  WITH CHECK (organization_id = app_current_org() OR app_rls_bypass());

-- Audit log: read within tenant; insert for tenant or platform-level (null org) events.
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_read ON "audit_logs" FOR SELECT
  USING (organization_id = app_current_org() OR app_rls_bypass());
CREATE POLICY audit_insert ON "audit_logs" FOR INSERT
  WITH CHECK (organization_id = app_current_org() OR organization_id IS NULL OR app_rls_bypass());

-- Grants for the runtime role, when it exists (created by infra, see docker/postgres/init.sql).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO reos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON organizations, companies, branches, departments, teams, team_members, users, memberships, permissions, roles, role_permissions, membership_roles, refresh_tokens TO reos_app';
    -- Append-only audit log.
    EXECUTE 'GRANT SELECT, INSERT ON audit_logs TO reos_app';
  ELSE
    RAISE NOTICE 'role reos_app not found: grants skipped';
  END IF;
END $$;
