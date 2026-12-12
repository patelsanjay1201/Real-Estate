// Test environment. Point these at a disposable database; CI provides Postgres and Redis services.
process.env.NODE_ENV = 'test';
process.env.APP_DATABASE_URL ??= 'postgresql://reos_app:reos_app@localhost:5432/reos_test';
process.env.TEST_OWNER_DATABASE_URL ??= 'postgresql://reos:reos@localhost:5432/reos_test';
process.env.REDIS_URL ??= 'redis://localhost:6379/15';
process.env.JWT_ACCESS_SECRET ??= 'test-secret-test-secret-test-secret-0123456789';
process.env.LOGIN_MAX_FAILURES ??= '5';
process.env.JOBS_ENABLED ??= 'false';
process.env.INBOUND_EMAIL_ADDRESS ??= 'leads@inbound.test';
