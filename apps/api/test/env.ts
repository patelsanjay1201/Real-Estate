import { tmpdir } from 'node:os';

// Test environment. Point these at a disposable database; CI provides Postgres and Redis services.
process.env.NODE_ENV = 'test';
process.env.APP_DATABASE_URL ??= 'postgresql://reos_app:reos_app@localhost:5432/reos_test';
process.env.TEST_OWNER_DATABASE_URL ??= 'postgresql://reos:reos@localhost:5432/reos_test';
process.env.REDIS_URL ??= 'redis://localhost:6379/15';
process.env.JWT_ACCESS_SECRET ??= 'test-secret-test-secret-test-secret-0123456789';
process.env.LOGIN_MAX_FAILURES ??= '5';
process.env.JOBS_ENABLED ??= 'false';
// MFA is optional in tests; the MFA suite turns the role requirement on itself (test/mfa-required-env.ts).
process.env.MFA_REQUIRED_ROLES ??= '';
process.env.INBOUND_EMAIL_ADDRESS ??= 'leads@inbound.test';
process.env.META_LEADS_PROVIDER ??= 'graph';
process.env.META_APP_SECRET ??= 'test-meta-app-secret-0123456789';
process.env.META_VERIFY_TOKEN ??= 'test-meta-verify-token-0123456789';
process.env.WHATSAPP_PROVIDER ??= 'cloud';
process.env.VOICE_PROVIDER ??= 'elevenlabs';
// A stand-in for Meta's Graph API that the Meta lead ads tests start on this port.
process.env.META_GRAPH_URL ??= 'http://127.0.0.1:47811';
process.env.SECRETS_KEY ??= 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
// A stand-in for Ollama's chat API that the AI suggestion tests start on this port.
process.env.LLM_PROVIDER ??= 'ollama';
process.env.OLLAMA_URL ??= 'http://127.0.0.1:47813';
process.env.OLLAMA_MODEL ??= 'test-model';
process.env.LLM_TIMEOUT_SECONDS ??= '5';
// Customer documents go to a temporary folder; the S3 adapter test uses S3_TEST_ENDPOINT (moto in CI).
process.env.STORAGE_PROVIDER ??= 'local';
process.env.STORAGE_LOCAL_DIR ??= `${tmpdir()}/reos-test-documents`;
process.env.DOCUMENT_MAX_MB ??= '2';
// Scheduled Facebook and Instagram posts (M2): the same Meta stand-in port; the social suite serves the
// API on PUBLIC_API_URL so the stand-in can fetch images through their signed links.
process.env.SOCIAL_PROVIDER ??= 'graph';
process.env.META_APP_ID ??= '1234567890123';
process.env.PUBLIC_API_URL ??= 'http://127.0.0.1:47815';
process.env.MEDIA_MAX_MB ??= '5';
