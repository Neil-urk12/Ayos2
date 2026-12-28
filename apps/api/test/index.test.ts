// The Worker itself, as Cloudflare calls it.
import { expect, onTestFinished, test, vi } from 'vitest';

import worker from '../src/index.ts';
import type { Job } from '../src/jobs.ts';
import { API, DASHBOARD } from './harness.ts';

const env = {
  TURSO_DATABASE_URL: 'http://127.0.0.1:1',
  TURSO_AUTH_TOKEN: '',
  BETTER_AUTH_SECRET: 'a-secret-only-for-tests-32-characters',
  BETTER_AUTH_URL: API,
  WEB_ORIGINS: DASHBOARD,
  EXPO_ACCESS_TOKEN: 'expo-secret',
} as unknown as Env;

test('a request finishes even if the client disconnects', async () => {
  const waitUntil = vi.fn<(work: Promise<unknown>) => void>();
  const ctx = { waitUntil } as unknown as ExecutionContext;
  const response = await worker.fetch(new Request(`${API}/health`), env, ctx);
  expect(response.status).toBe(200);
  // Cloudflare may stop anything it wasn't asked to wait for.
  expect(waitUntil).toHaveBeenCalledTimes(1);
  expect(await waitUntil.mock.calls[0][0]).toBe(response);
});

test('only the dashboard can make changes: on the API’s own address, or one in WEB_ORIGINS', async () => {
  const ctx = { waitUntil() {} } as unknown as ExecutionContext;
  const change = async (origin: string, changes: Partial<Env> = {}) => {
    const response = await worker.fetch(
      new Request(`${API}/api/settings`, { method: 'PUT', headers: { origin } }),
      { ...env, ...changes },
      ctx,
    );
    return ((await response.json()) as { code: string }).code;
  };
  // Let through, as far as signing in.
  expect(await change(API)).toBe('SIGNED_OUT');
  expect(await change(DASHBOARD)).toBe('SIGNED_OUT');
  expect(await change('https://elsewhere.example')).toBe('BAD_ORIGIN');
  // As in production, where the address may have been filled in with a slash at the end.
  const deployed = { BETTER_AUTH_URL: `${API}/`, WEB_ORIGINS: '' } as Partial<Env>;
  expect(await change(API, deployed)).toBe('SIGNED_OUT');
  expect(await change(DASHBOARD, deployed)).toBe('BAD_ORIGIN');
});

test('jobs get the Expo access token', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ data: {} }));
  vi.stubGlobal('fetch', fetch);
  onTestFinished(() => void vi.unstubAllGlobals());
  const message = {
    body: { type: 'check-receipts', receipts: { r1: 'ExponentPushToken[a]' } },
    attempts: 1,
    ack: vi.fn<() => void>(),
  };
  await worker.queue({ messages: [message] } as unknown as MessageBatch<Job>, env);
  expect(message.ack).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1].headers).toMatchObject({ authorization: 'Bearer expo-secret' });
});
