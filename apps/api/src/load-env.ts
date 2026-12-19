/**
 * Loads the API's own `.env` before anything else is imported.
 *
 * Prisma's client reads `packages/db/.env` when it is first imported and copies every value into
 * `process.env`. Without this file, a `packages/db/.env` copied from an older example (with
 * `WHATSAPP_PROVIDER=none` and similar) silently won over `apps/api/.env`, and channels stayed
 * "Not connected" with no hint why (fix list F-01).
 *
 * Order of precedence after this runs: real environment variables, then `apps/api/.env`, then
 * anything Prisma adds from `packages/db/.env` (which should hold only MIGRATION_DATABASE_URL).
 * Import this module first in every entry point (`main.ts`, the CLI scripts).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const API_ENV = resolve(__dirname, '..', '.env');
const DB_ENV = resolve(__dirname, '..', '..', '..', 'packages', 'db', '.env');

/** Keys a `packages/db/.env` may hold without being reported. */
const DB_ENV_ALLOWED = new Set(['MIGRATION_DATABASE_URL']);

/** Minimal `.env` key reader: the names of the variables a file sets (values are never logged). */
export function envKeys(text: string): string[] {
  const keys: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(raw);
    if (m) keys.push(m[1]);
  }
  return keys;
}

/** The keys in a db `.env` that the API would otherwise have picked up from there. */
export function strayDbKeys(dbEnvText: string): string[] {
  return envKeys(dbEnvText).filter((k) => !DB_ENV_ALLOWED.has(k));
}

function load() {
  if (process.env.NODE_ENV === 'test') return; // tests set their own environment (test/env.ts)
  if (existsSync(API_ENV)) process.loadEnvFile(API_ENV);
  if (existsSync(DB_ENV)) {
    const stray = strayDbKeys(readFileSync(DB_ENV, 'utf8'));
    if (stray.length) {
      console.warn(
        `[config] packages/db/.env sets ${stray.join(', ')}. The API ignores these and uses apps/api/.env; ` +
          'packages/db/.env needs only MIGRATION_DATABASE_URL.',
      );
    }
  }
}

load();
