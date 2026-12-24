// The Worker itself, as Cloudflare calls it.
import { expect, test, vi } from 'vitest';

import worker from '../src/index.ts';
import { API, DASHBOARD } from './harness.ts';

test('a request finishes even if the client disconnects', async () => {
  const env = {
    TURSO_DATABASE_URL: 'http://127.0.0.1:1',
    TURSO_AUTH_TOKEN: '',
    BETTER_AUTH_SECRET: 'a-secret-only-for-tests-32-characters',
    BETTER_AUTH_URL: API,
    WEB_ORIGINS: DASHBOARD,
  } as unknown as Env;
  const waitUntil = vi.fn<(work: Promise<unknown>) => void>();
  const ctx = { waitUntil } as unknown as ExecutionContext;
  const response = await worker.fetch(new Request(`${API}/health`), env, ctx);
  expect(response.status).toBe(200);
  // Cloudflare may stop anything it wasn't asked to wait for.
  expect(waitUntil).toHaveBeenCalledTimes(1);
  expect(await waitUntil.mock.calls[0][0]).toBe(response);
});
