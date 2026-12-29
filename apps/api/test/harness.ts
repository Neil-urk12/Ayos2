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
import { EMBEDDING_MODEL, type Ai } from '../src/embedding.ts';
import { runJobs, type Job } from '../src/jobs.ts';
import type { Files } from '../src/photos.ts';

export const API = 'http://localhost:8787';
export const DASHBOARD = 'http://localhost:5173';
export const PASSWORD = 'correct horse battery';

/** An 8×8 grey square, made with Pillow. */
const PIXEL = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABsSFBcUERsXFhceHBsgKEIrKCUlKFE6PTBCYFVlZF9VXVtqeJmBanGQ' +
    'c1tdhbWGkJ6jq62rZ4C8ybqmx5moq6T/wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAA' +
    'AAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z',
  'base64',
);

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

/** `body` is sent as JSON, or as it is if it's bytes. */
type CallOptions = {
  body?: unknown;
  cookie?: string;
  ip?: string;
  /** The dashboard's, unless it says otherwise. Null for none, like the app. */
  origin?: string | null;
  /** The app's session token. */
  token?: string;
  expectedUser?: string;
};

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
  const bucket = fakeBucket();
  const queue = fakeQueue();
  const services = { db, auth, webOrigins: [DASHBOARD], files: bucket.files, jobs: queue.jobs };
  const app = createApp(() => services);

  let calls = 0;
  async function call(method: string, path: string, options: CallOptions = {}) {
    calls += 1;
    const { body, cookie, token, origin = DASHBOARD, expectedUser } = options;
    const isBytes = body instanceof Uint8Array;
    return app.request(`${API}${path}`, {
      method,
      headers: {
        ...(origin === null ? {} : { origin }),
        // A new visitor each time, so only the rate limit test runs into the limit.
        'cf-connecting-ip': options.ip ?? `10.0.${calls >> 8}.${calls & 255}`,
        ...(body === undefined
          ? {}
          : { 'content-type': isBytes ? 'image/jpeg' : 'application/json' }),
        ...(cookie ? { cookie } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(expectedUser === undefined ? {} : { 'x-expected-user': expectedUser }),
      },
      body: body === undefined || isBytes ? (body as BodyInit | undefined) : JSON.stringify(body),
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

  return { app, db, call, signUp, setRole, resetLinks, bucket, queue };
}

/** R2 in memory. Set `failing` to a method to make it throw, as when R2 is down. */
function fakeBucket() {
  const stored = new Map<string, Uint8Array>();
  const bucket = { stored, failing: null as keyof Files | null, files: {} as Files };
  const check = (method: keyof Files) => {
    if (bucket.failing === method) throw new Error('R2 is down');
  };
  bucket.files = {
    async put(key, file) {
      check('put');
      stored.set(key, file.slice());
    },
    async get(key) {
      check('get');
      const file = stored.get(key);
      return file ? { arrayBuffer: async () => file.slice().buffer as ArrayBuffer } : null;
    },
    async delete(key) {
      check('delete');
      stored.delete(key);
    },
  };
  return bucket;
}

type Tools = Parameters<typeof runJobs>[1];

/** The queue. Jobs wait in `sent` until a test delivers them. */
function fakeQueue() {
  const sent: Job[] = [];
  /** How long each of them was told to wait. */
  const delays: number[] = [];
  const queue = {
    sent,
    delays,
    failing: false,
    jobs: {
      async send(job: Job, { delaySeconds } = { delaySeconds: 0 }) {
        if (queue.failing) throw new Error('The queue is down');
        sent.push(job);
        delays.push(delaySeconds);
      },
    },
    /** Delivers a job as the queue would, and returns whether it was done or has to be retried. */
    async deliver(
      job: Job,
      tools: Pick<Tools, 'db' | 'files' | 'ai'> & Partial<Tools>,
      attempts = 1,
    ) {
      let outcome: 'neither' | 'done' | 'retry' = 'neither';
      const message = {
        body: job,
        attempts,
        ack: () => void (outcome = 'done'),
        retry: () => void (outcome = 'retry'),
      };
      await runJobs([message], { jobs: queue.jobs, expoToken: undefined, ...tools });
      return outcome;
    },
  };
  return queue;
}

/** The AI: `see` turns a photo into the first few numbers of its vector; the rest are 0. */
export const fakeAi = (see: (photo: Buffer) => number[] | Promise<number[]>): Ai => ({
  async run(model, input) {
    if (model !== EMBEDDING_MODEL) throw new Error(`No such model: ${model}`);
    const { messages } = input as { messages: { content: { image_url: { url: string } }[] }[][] };
    const [prefix, base64] = messages[0][0].content[0].image_url.url.split(',');
    if (prefix !== 'data:image/jpeg;base64') throw new Error(`Not a JPEG data URI: ${prefix}`);
    const embedding = Array.from({ length: 768 }, () => 0);
    (await see(Buffer.from(base64, 'base64'))).forEach((value, i) => (embedding[i] = value));
    return { data: [{ object: 'embedding', index: 0, embedding }] };
  },
});

/**
 * A small real JPEG. `label` goes in a comment, so that photos can be told apart, and `size` pads
 * the image data to that many bytes in all.
 */
export function jpeg(label = '', size = 0): Uint8Array {
  const comment = Buffer.from(label);
  const start = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0, comment.length + 2]),
    comment,
    PIXEL.subarray(2, -2),
  ]);
  const padding = Buffer.alloc(Math.max(0, size - start.length - 2));
  return new Uint8Array(Buffer.concat([start, padding, Buffer.from([0xff, 0xd9])]));
}

export function cookieOf(response: Response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}
