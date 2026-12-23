import 'reflect-metadata';
import { validateEnv } from './env';

/** Only the rules about the social simulator (ADR 0038); the rest of the configuration is covered by the API tests. */
describe('environment: social simulator', () => {
  const base = { APP_DATABASE_URL: 'postgresql://reos_app:x@localhost:5432/reos', JWT_ACCESS_SECRET: 'x'.repeat(40) };

  it('allows the simulator in development and test', () => {
    expect(validateEnv({ ...base, NODE_ENV: 'development', SOCIAL_PROVIDER: 'simulator' }).SOCIAL_PROVIDER).toBe('simulator');
    expect(validateEnv({ ...base, NODE_ENV: 'test', SOCIAL_PROVIDER: 'simulator' }).SOCIAL_PROVIDER).toBe('simulator');
  });

  it('refuses the simulator in production', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', MFA_REQUIRED_ROLES: '', SOCIAL_PROVIDER: 'simulator' })).toThrow(
      /simulator is for development/,
    );
  });

  it('refuses an unknown provider', () => {
    expect(() => validateEnv({ ...base, SOCIAL_PROVIDER: 'fake' })).toThrow(/SOCIAL_PROVIDER/);
  });
});
