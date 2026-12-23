-- Simulated social accounts (ADR 0036): connected through SOCIAL_PROVIDER=simulator, never published to Meta.
-- reos_app may set the flag on INSERT (table-level grant) but has no UPDATE grant on it, so an account
-- can never turn from simulated into real or back.
ALTER TABLE "social_accounts" ADD COLUMN "simulated" BOOLEAN NOT NULL DEFAULT false;

-- A simulated account is always connected through Facebook Login's simulated flow, never a pasted token.
ALTER TABLE "social_accounts" ADD CONSTRAINT social_accounts_simulated_method
  CHECK (NOT simulated OR connect_method = 'FACEBOOK_LOGIN');
