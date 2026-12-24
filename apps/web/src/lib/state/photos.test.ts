import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POLL_MS } from '#lib/poll.ts';
import { fakeApi, fakeTab, json, unreachable } from '#lib/testing/browser.ts';
import { photos } from './photos.svelte.ts';

vi.mock('$app/env/public', () => ({ PUBLIC_API_URL: '' }));

const ROUTE = 'GET /api/staff/reports/G/photos';
const photo = { id: 'p1', reportId: 'G', url: 'http://api.test/photos/p1.jpg' };

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	fakeTab();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('photos', () => {
	it('load while a group is on screen, and stay when a refresh fails', async () => {
		const api = fakeApi({ [ROUTE]: unreachable });
		const stop = photos.watch(['G']);
		expect(photos.of('G')).toEqual({ photos: null, failed: false });
		await vi.advanceTimersByTimeAsync(0);
		expect(photos.of('G')).toEqual({ photos: null, failed: true });

		api.answers[ROUTE] = json({ photos: [photo] });
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(photos.of('G')).toEqual({ photos: [photo], failed: false });
		api.answers[ROUTE] = unreachable;
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(photos.of('G')).toEqual({ photos: [photo], failed: true });

		stop();
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(photos.of('G')).toBeUndefined();
		expect(api.count(ROUTE)).toBe(3);
	});
});
