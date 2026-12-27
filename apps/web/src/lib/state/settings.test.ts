import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POLL_MS } from '#lib/poll.ts';
import { fakeApi, fakeTab, json, unreachable } from '#lib/testing/browser.ts';
import { DEFAULT_SETTINGS } from './settings.svelte.ts';

vi.mock('$app/env/public', () => ({ PUBLIC_API_URL: '' }));

const SETTINGS = 'GET /api/settings';
/** Settings with this critical cutoff. */
const saved = (criticalThreshold: number, updatedAt: string) => ({
	...DEFAULT_SETTINGS,
	criticalThreshold,
	updatedAt
});

let settings: (typeof import('./settings.svelte.ts'))['settings'];
let api: ReturnType<typeof fakeApi>;
let stop = () => {};

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.resetModules();
	({ settings } = await import('./settings.svelte.ts'));
	fakeTab();
	api = fakeApi({ [SETTINGS]: json(saved(70, '2026-11-01T00:00:00.000Z')) });
});
afterEach(() => {
	stop();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

async function start() {
	stop = settings.start();
	await vi.advanceTimersByTimeAsync(0);
}
const nextPoll = () => vi.advanceTimersByTimeAsync(POLL_MS);

describe('settings', () => {
	it('come from the API, and only change when someone saved', async () => {
		await start();
		expect([settings.loaded, settings.current.criticalThreshold]).toEqual([true, 70]);
		const before = settings.current;
		await nextPoll();
		expect(settings.current).toBe(before);
	});

	it('fall back to the defaults, with a message, until they have loaded once', async () => {
		api.answers[SETTINGS] = unreachable;
		await start();
		expect([settings.loaded, settings.current.criticalThreshold]).toEqual([false, 80]);
		expect(settings.error).toMatch('Scores use the default weights for now.');
		api.answers[SETTINGS] = json(saved(70, '2026-11-01T00:00:00.000Z'));
		await nextPoll();
		expect([settings.error, settings.current.criticalThreshold]).toEqual([null, 70]);
		api.answers[SETTINGS] = unreachable;
		await nextPoll();
		expect([settings.error, settings.current.criticalThreshold]).toEqual([null, 70]);
	});
});
