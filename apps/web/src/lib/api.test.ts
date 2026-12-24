import { afterEach, describe, expect, it, vi } from 'vitest';

import { api, ApiError } from './api.ts';
import { fakeApi, json, unreachable } from './testing/browser.ts';

vi.mock('$app/env/public', () => ({ PUBLIC_API_URL: 'http://api.test' }));

afterEach(() => vi.unstubAllGlobals());

const failure = (promise: Promise<unknown>) =>
	promise.then(
		() => expect.fail('It should have failed.'),
		(error: ApiError) => {
			expect(error).toBeInstanceOf(ApiError);
			return { status: error.status, code: error.code, message: error.message };
		}
	);

describe('api', () => {
	it('sends the cookie and JSON to the API’s address, and returns its JSON', async () => {
		const { calls } = fakeApi({ 'POST http://api.test/api/things': json({ id: 7 }) });
		expect(await api('/api/things', { method: 'POST', body: { a: 1 } })).toEqual({ id: 7 });
		expect(calls[0].body).toEqual({ a: 1 });
		expect(calls[0].init).toMatchObject({
			credentials: 'include',
			headers: { 'content-type': 'application/json' }
		});
	});

	it('fails with the API’s status, code and message', async () => {
		fakeApi({
			'GET http://api.test/x': json({ code: 'CHANGED', message: 'Changed meanwhile.' }, 409)
		});
		expect(await failure(api('/x'))).toEqual({
			status: 409,
			code: 'CHANGED',
			message: 'Changed meanwhile.'
		});
	});

	it('says when there’s no connection, or no server', async () => {
		fakeApi({ 'GET http://api.test/x': unreachable });
		vi.stubGlobal('navigator', { onLine: true });
		expect(await failure(api('/x'))).toMatchObject({
			status: 0,
			code: 'OFFLINE',
			message: 'Couldn’t reach the server. Check your connection and try again.'
		});
		vi.stubGlobal('navigator', { onLine: false });
		expect(await failure(api('/x'))).toMatchObject({
			message: 'No internet connection. Check your connection and try again.'
		});
	});

	it('gives up after the timeout, also while the answer is still arriving', async () => {
		const never = () => new Promise<Response>(() => {});
		vi.stubGlobal('fetch', (_: string, { signal }: RequestInit) =>
			Promise.race([
				never(),
				new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)))
			])
		);
		expect(await failure(api('/x', { timeoutMs: 5 }))).toMatchObject({
			status: 0,
			code: 'TIMEOUT'
		});

		vi.stubGlobal('fetch', async (_: string, { signal }: RequestInit) => ({
			ok: true,
			text: () =>
				new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)))
		}));
		expect(await failure(api('/x', { timeoutMs: 5 }))).toMatchObject({ code: 'TIMEOUT' });
	});

	it('doesn’t take a web page for an answer', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		fakeApi({ 'GET http://api.test/x': new Response('<!doctype html>') });
		expect(await failure(api('/x'))).toMatchObject({ status: 200, code: 'BAD_RESPONSE' });
		fakeApi({ 'GET http://api.test/x': new Response('Bad gateway', { status: 502 }) });
		expect(await failure(api('/x'))).toMatchObject({ status: 502, code: 'BAD_RESPONSE' });
	});
});
