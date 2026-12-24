import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POLL_MS } from '#lib/poll.ts';
import { fakeApi, fakeTab, json, unreachable } from '#lib/testing/browser.ts';
import { NOT_SAVED } from './reports.svelte.ts';
import { DEFAULT_SETTINGS } from './settings.svelte.ts';

vi.mock('$app/env/public', () => ({ PUBLIC_API_URL: '' }));

const SETTINGS = 'GET /api/settings';
/** Settings with this critical cutoff. The severity weight isn't one the page's slider stops at. */
const saved = (criticalThreshold: number, updatedAt: string) => ({
	...DEFAULT_SETTINGS,
	weights: { severity: 0.33, safety: 0.32, age: 0.15, reports: 0.2 },
	criticalThreshold,
	updatedAt
});

let settings: (typeof import('./settings.svelte.ts'))['settings'];
let weights: (typeof import('./weights.svelte.ts'))['weights'];
let api: ReturnType<typeof fakeApi>;
let stop = () => {};

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.resetModules();
	({ settings } = await import('./settings.svelte.ts'));
	({ weights } = await import('./weights.svelte.ts'));
	fakeTab();
	api = fakeApi({ [SETTINGS]: json(saved(70, '2026-11-01T00:00:00.000Z')) });
});
afterEach(() => {
	stop();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

/** What the page does whenever the settings change. */
const sync = () => weights.sync(settings.current);
async function start() {
	stop = settings.start();
	await vi.advanceTimersByTimeAsync(0);
	sync();
}
async function nextPoll() {
	await vi.advanceTimersByTimeAsync(POLL_MS);
	sync();
}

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

describe('the weights form', () => {
	const colleagueSaves = () => {
		api.answers[SETTINGS] = json(saved(60, '2026-11-02T00:00:00.000Z'));
	};

	it('shows what’s saved, and follows it', async () => {
		await start();
		expect(weights.criticalThreshold).toBe(70);
		expect(weights.factors.map((f) => f.weight)).toEqual([0.33, 0.32, 0.15, 0.2]);
		colleagueSaves();
		await nextPoll();
		expect(weights.criticalThreshold).toBe(60);
	});

	it.each([
		['a weight', () => (weights.factors[0].weight = 0.5)],
		['the cutoff', () => (weights.criticalThreshold = 90)],
		['the match score', () => (weights.duplicateScoreThreshold = 0.9)],
		['the radius', () => (weights.clusterRadiusMeters = 50)],
		['the window', () => (weights.recurrenceWindowDays = 60)],
		['everything, with Reset defaults', () => weights.resetDefaults()]
	])('keeps an unsaved change to %s', async (_, edit) => {
		await start();
		edit();
		const form = () => [
			...weights.factors.map((f) => f.weight),
			weights.criticalThreshold,
			weights.duplicateScoreThreshold,
			weights.clusterRadiusMeters,
			weights.recurrenceWindowDays
		];
		const edited = form();
		colleagueSaves();
		await nextPoll();
		expect(form()).toEqual(edited);
	});

	it('drops unsaved changes when the page closes', async () => {
		await start();
		weights.resetDefaults();
		weights.close();
		sync();
		expect([weights.criticalThreshold, weights.savedNotice]).toEqual([70, null]);
	});

	it('says that saving isn’t possible yet, and keeps the edits', async () => {
		await start();
		weights.criticalThreshold = 90;
		await weights.saveChanges();
		expect([weights.savedNotice, weights.noticeIsError]).toEqual([NOT_SAVED, true]);
		expect(weights.criticalThreshold).toBe(90);
	});
});
