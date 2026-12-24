import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { poll, POLL_MS, type Polling } from './poll.ts';
import { fakeTab } from './testing/browser.ts';

let tab: ReturnType<typeof fakeTab>;
/** The loads so far, for tests to answer. */
let loads: (PromiseWithResolvers<string> & { signal: AbortSignal })[];
let shown: string[];
let errors: unknown[];
let polling: Polling;

function start() {
	polling = poll(
		(signal) => {
			const load = { ...Promise.withResolvers<string>(), signal };
			loads.push(load);
			return load.promise;
		},
		(data) => shown.push(data),
		(error) => errors.push(error)
	);
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
	vi.useFakeTimers();
	tab = fakeTab();
	[loads, shown, errors] = [[], [], []];
	start();
});
afterEach(() => {
	polling.stop();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('poll', () => {
	it('loads at once, then again a while after each answer', async () => {
		expect(loads).toHaveLength(1);
		loads[0].resolve('a');
		await vi.advanceTimersByTimeAsync(POLL_MS - 1);
		expect(loads).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(loads).toHaveLength(2);
		loads[1].resolve('b');
		await settle();
		expect(shown).toEqual(['a', 'b']);
	});

	it('never starts a load while one is under way', async () => {
		await vi.advanceTimersByTimeAsync(5 * POLL_MS);
		expect(loads).toHaveLength(1);
	});

	it('goes on after a failure', async () => {
		loads[0].reject(new Error('down'));
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(errors).toHaveLength(1);
		loads[1].resolve('b');
		await settle();
		expect(shown).toEqual(['b']);
	});

	it('pauses while the tab is hidden, and loads when it’s shown', async () => {
		loads[0].resolve('a');
		await settle();
		tab.setHidden(true);
		tab.comeOnline();
		await vi.advanceTimersByTimeAsync(5 * POLL_MS);
		expect(loads).toHaveLength(1);
		tab.setHidden(false);
		expect(loads).toHaveLength(2);
	});

	it('uses an answer that comes in while the tab is hidden, but doesn’t go on', async () => {
		tab.setHidden(true);
		loads[0].resolve('a');
		await vi.advanceTimersByTimeAsync(5 * POLL_MS);
		expect(shown).toEqual(['a']);
		expect(loads).toHaveLength(1);
	});

	it('loads when the connection comes back, once', async () => {
		loads[0].reject(new Error('offline'));
		await vi.advanceTimersByTimeAsync(POLL_MS / 2);
		tab.comeOnline();
		expect(loads).toHaveLength(2);
		loads[1].resolve('b');
		await vi.advanceTimersByTimeAsync(POLL_MS - 1);
		expect(loads).toHaveLength(2);
	});

	it('drops the answer, or failure, of a load that a newer one replaced', async () => {
		tab.setHidden(true);
		tab.setHidden(false);
		expect(loads).toHaveLength(2);
		expect(loads[0].signal.aborted).toBe(true);
		loads[1].resolve('new');
		await settle();
		loads[0].resolve('old');
		await settle();
		expect(shown).toEqual(['new']);

		tab.comeOnline();
		tab.comeOnline();
		loads[2].reject(new Error('aborted'));
		await settle();
		expect(errors).toEqual([]);
	});

	it('refreshes when asked: drops the load under way, and waits again after the new one', async () => {
		expect(polling.loading()).toBe(true);
		polling.refresh();
		expect(loads[0].signal.aborted).toBe(true);
		loads[1].resolve('new');
		loads[0].resolve('old');
		await vi.advanceTimersByTimeAsync(POLL_MS - 1);
		expect([shown, loads.length, polling.loading()]).toEqual([['new'], 2, false]);
		polling.refresh();
		expect(loads).toHaveLength(3);
		loads[2].resolve('newer');
		await vi.advanceTimersByTimeAsync(POLL_MS - 1);
		expect([shown, loads.length]).toEqual([['new', 'newer'], 3]);
	});

	it('also drops the load under way when asked while the tab is hidden, and loads once shown', async () => {
		tab.setHidden(true);
		polling.refresh();
		loads[0].resolve('old');
		await vi.advanceTimersByTimeAsync(5 * POLL_MS);
		expect([shown, loads.length, polling.loading()]).toEqual([[], 1, false]);
		tab.setHidden(false);
		expect(loads).toHaveLength(2);
	});

	it('stops: no more loads, and no late answer', async () => {
		polling.stop();
		expect(loads[0].signal.aborted).toBe(true);
		loads[0].resolve('late');
		await vi.advanceTimersByTimeAsync(5 * POLL_MS);
		tab.comeOnline();
		tab.setHidden(false);
		polling.refresh();
		expect(shown).toEqual([]);
		expect(loads).toHaveLength(1);
	});
});
