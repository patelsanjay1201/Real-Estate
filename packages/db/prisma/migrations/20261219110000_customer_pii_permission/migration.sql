-- G-07: phone numbers and emails are masked unless the member holds customer:pii:read.
-- System roles get the permission from the catalog when the API starts (all but Marketing Manager).
-- Custom roles made before this change saw full contact details, so they keep doing so; an admin
-- can take the permission away on the Roles page.
INSERT INTO permissions (key, description)
VALUES ('customer:pii:read', 'See customers'' full phone numbers and email addresses; without it they are masked (for example +91******678)')
ON CONFLICT (key) DO NOTHING;

-- roles and role_permissions have forced row-level security, so this one-off backfill lifts it for its own session.
SELECT set_config('app.rls_bypass', 'on', false);
INSERT INTO role_permissions (organization_id, role_id, permission_key)
SELECT r.organization_id, r.id, 'customer:pii:read'
FROM roles r
WHERE NOT r.is_system
ON CONFLICT DO NOTHING;
SELECT set_config('app.rls_bypass', '', false);
