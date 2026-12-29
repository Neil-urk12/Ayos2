import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api, ApiError } from './api';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));

let answer: (init: RequestInit) => Response | Promise<Response>;
let sent: RequestInit;

beforeEach(() => {
  answer = () => Response.json({});
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => answer((sent = init)));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Doesn't answer until the request is dropped. */
const never = ({ signal }: RequestInit) =>
  new Promise<Response>((_, reject) => {
    signal!.addEventListener('abort', () => reject(signal!.reason));
  });
const errorOf = (request: Promise<unknown>) => request.catch((error: unknown) => error as ApiError);

describe('api', () => {
  it('sends a photo as it is, and says it’s a JPEG', async () => {
    const photo = Uint8Array.of(0xff, 0xd8, 0xff, 0);
    await api('/api/reports/AY-22222222/photos/0', { method: 'PUT', body: photo });
    expect(sent.body).toBe(photo);
    expect(new Headers(sent.headers).get('content-type')).toBe('image/jpeg');
  });

  it('sends anything else as JSON', async () => {
    await api('/api/reports/AY-22222222/confirm', { method: 'POST', body: { value: 'fixed' } });
    expect(sent.body).toBe('{"value":"fixed"}');
    expect(new Headers(sent.headers).get('content-type')).toBe('application/json');
  });

  it('drops a request when it’s told to', async () => {
    answer = never;
    const controller = new AbortController();
    const error = errorOf(api('/api/reports', { signal: controller.signal }));
    controller.abort();
    expect(await error).toMatchObject({ code: 'OFFLINE' });
  });

  it('still gives up after a while then', async () => {
    answer = never;
    const { signal } = new AbortController();
    const error = await errorOf(api('/api/reports', { signal, timeoutMs: 1 }));
    expect(error).toMatchObject({ status: 0, code: 'TIMEOUT' });
  });

  it('passes on which report another one was merged into', async () => {
    const body = {
      code: 'MERGED',
      message: 'It’s part of another one.',
      mergedInto: 'AY-33333333',
    };
    answer = () => Response.json(body, { status: 409 });
    expect(await errorOf(api('/api/reports/AY-22222222/join'))).toMatchObject({
      status: 409,
      ...body,
    });
  });
});
