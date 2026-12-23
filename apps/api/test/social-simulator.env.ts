// Loaded first by social-simulator.api-spec.ts, before the app module reads its configuration:
// this suite runs the built-in Meta simulator (ADR 0036) instead of the Graph API stand-in.
process.env.SOCIAL_PROVIDER = 'simulator';
process.env.PUBLIC_API_URL = 'http://127.0.0.1:47816';
