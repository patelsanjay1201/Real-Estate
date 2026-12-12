-- Runs once when the Postgres volume is first created (local development only).
-- reos     : owns the schema and runs migrations
-- reos_app : runtime role used by the API; not an owner, not a superuser, so RLS always applies
CREATE ROLE reos LOGIN PASSWORD 'reos' CREATEDB;
CREATE ROLE reos_app LOGIN PASSWORD 'reos_app';
CREATE DATABASE reos OWNER reos;
CREATE DATABASE reos_test OWNER reos;
CREATE DATABASE reos_shadow OWNER reos; -- scratch database for migration drift checks
