import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createClient } from '@libsql/client';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { onTestFinished } from 'vitest';

import { createApp } from '../src/app.ts';
import { createAuth } from '../src/auth.ts';
import type { Database } from '../src/db/client.ts';
import * as schema from '../src/db/schema.ts';
import type { UserRole } from '../src/domain.ts';

export const API = 'http://localhost:8787';
export const DASHBOARD = 'http://localhost:5173';
export const PASSWORD = 'correct horse battery';

/** An empty database with the real migrations applied, deleted when the test ends. */
export async function testDatabase(): Promise<Database> {
  // A file, not ":memory:": libSQL opens a new connection after a transaction, which would get a
  // new, empty in-memory database.
  const dir = mkdtempSync(join(tmpdir(), 'ayos-api-'));
  const client = createClient({ url: `file:${join(dir, 'test.db')}` });
  onTestFinished(() => {
    client.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: join(import.meta.dirname, '../drizzle') });
  return db;
}

type CallOptions = { body?: unknown; cookie?: string; ip?: string; origin?: string };

/** The whole API on an empty database. */
export async function testApi() {
  const db = await testDatabase();
  const resetLinks: { email: string; url: string }[] = [];
  const auth = createAuth({
    db,
    secret: 'test-secret-that-is-at-least-32-characters',
    baseURL: API,
    webOrigins: [DASHBOARD],
    sendResetLink: (email, url) => void resetLinks.push({ email, url }),
  });
  const app = createApp(() => ({ db, auth, webOrigins: [DASHBOARD] }));

  let calls = 0;
  async function call(method: string, path: string, options: CallOptions = {}) {
    calls += 1;
    const { body, cookie, origin = DASHBOARD } = options;
    return app.request(`${API}${path}`, {
      method,
      headers: {
        origin,
        // A new visitor each time, so only the rate limit test runs into the limit.
        'cf-connecting-ip': options.ip ?? `10.0.${calls >> 8}.${calls & 255}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  /** Signs up an account, gives it a role, and returns its session cookie. */
  async function signUp(email: string, role: UserRole = 'resident') {
    const response = await call('POST', '/api/auth/sign-up/email', {
      body: { email, password: PASSWORD, name: 'Ana Cruz', lgu: 'Cebu City' },
    });
    if (!response.ok) throw new Error(`Sign-up failed: ${await response.text()}`);
    if (role !== 'resident') await setRole(email, role);
    return cookieOf(response);
  }

  async function setRole(email: string, role: UserRole) {
    await db.update(schema.user).set({ role }).where(eq(schema.user.email, email));
  }

  return { app, db, call, signUp, setRole, resetLinks };
}

export function cookieOf(response: Response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}
