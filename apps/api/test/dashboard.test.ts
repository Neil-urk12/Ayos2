import { expect, test, vi } from 'vitest';

import { dashboardPage } from '../src/dashboard.ts';
import { API } from './harness.ts';

/** Asks for a path. The dashboard's files are just its page, at /, as Cloudflare serves it. */
async function ask(path: string, init?: RequestInit, page = () => new Response('page')) {
  const fetch = vi.fn(async (_request: Request) => page());
  const files = { fetch } as unknown as Fetcher;
  const response = await dashboardPage(new Request(`${API}${path}`, init), files);
  return { response, asked: fetch.mock.calls.map(([request]) => request) };
}

test('every address of the dashboard gets its page', async () => {
  for (const path of ['/reports', '/duplicates?group=AY-1', '/no/such/page', '/apiary']) {
    const { response, asked } = await ask(path, { headers: { 'if-none-match': '"v1"' } });
    expect(await response?.text()).toBe('page');
    expect(asked[0].url).toBe(`${API}/`);
    // So that a page that hasn't changed isn't sent again.
    expect(asked[0].headers.get('if-none-match')).toBe('"v1"');
  }
  expect((await ask('/reports', { method: 'HEAD' })).asked[0].method).toBe('HEAD');
});

test('the API’s paths and missing files don’t', async () => {
  const paths = ['/api', '/api/nope', '/photos/nope.jpg', '/health', '/_app/immutable/old.js'];
  for (const path of paths) expect((await ask(path)).response).toBeNull();
  expect((await ask('/reports', { method: 'POST' })).response).toBeNull();
});

test('an unchanged page is answered as such, and a missing dashboard isn’t a page', async () => {
  const unchanged = await ask('/reports', {}, () => new Response(null, { status: 304 }));
  expect(unchanged.response?.status).toBe(304);
  const missing = await ask('/reports', {}, () => new Response(null, { status: 404 }));
  expect(missing.response).toBeNull();
});
