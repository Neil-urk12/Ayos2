import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POLL_MS } from '#lib/poll.ts';
import {
	account,
	fakeApi,
	fakeTab,
	json,
	reportJson,
	signedOut,
	unreachable
} from '#lib/testing/browser.ts';
import { staff } from './auth.svelte.ts';
import {
	ANALYSIS_TIMEOUT_MS,
	DAY_MS,
	manualCheckReason,
	reports,
	toReportDoc
} from './reports.svelte.ts';

vi.mock('$app/env/public', () => ({ PUBLIC_API_URL: '' }));

const LIST = 'GET /api/staff/reports';
const list = (...items: ReturnType<typeof reportJson>[]) => json({ reports: items });
const ids = () => reports.docs.map((d) => d.id);

let api: ReturnType<typeof fakeApi>;
let stop = () => {};

beforeEach(async () => {
	vi.useFakeTimers({ now: new Date(2026, 10, 27, 9, 43) });
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	fakeTab();
	api = fakeApi({
		'POST /api/auth/sign-in/email': json({}),
		'GET /api/me': json(account('staff')),
		[LIST]: list(reportJson('A'))
	});
	await staff.signIn('ana@lgu.gov.ph', 'secret');
	stop = reports.start();
	await vi.advanceTimersByTimeAsync(0);
});
afterEach(() => {
	stop();
	reports.stop();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});
const nextPoll = () => vi.advanceTimersByTimeAsync(POLL_MS);

describe('the list of reports', () => {
	it('follows the API', async () => {
		expect([ids(), reports.loaded, reports.error]).toEqual([['A'], true, null]);
		api.answers[LIST] = list(reportJson('A'), reportJson('B', { mergedInto: 'A' }));
		await nextPoll();
		expect(ids()).toEqual(['A', 'B']);
		expect(reports.childrenOf('A').map((d) => d.id)).toEqual(['B']);
	});

	it('is left alone when nothing changed', async () => {
		const before = reports.docs;
		await nextPoll();
		expect(api.count(LIST)).toBe(2);
		expect(reports.docs).toBe(before);
	});

	it('stays, with a message, while refreshing fails', async () => {
		api.answers[LIST] = unreachable;
		await nextPoll();
		expect(ids()).toEqual(['A']);
		expect(reports.error).toBe(
			'Couldn’t refresh the reports, so these are from Nov 27, 9:43 AM. Couldn’t reach the server. Check your connection and try again.'
		);
		api.answers[LIST] = list(reportJson('A'));
		await nextPoll();
		expect(reports.error).toBeNull();
	});

	it('says when it couldn’t be loaded at all', async () => {
		stop();
		reports.stop();
		api.answers[LIST] = json({ code: 'INTERNAL', message: 'Something went wrong.' }, 500);
		stop = reports.start();
		await vi.advanceTimersByTimeAsync(0);
		expect([reports.loaded, reports.error]).toEqual([
			false,
			'Couldn’t load reports. Something went wrong.'
		]);
	});

	it('ends the session when the API says so', async () => {
		api.answers[LIST] = signedOut();
		await nextPoll();
		expect(staff.signedIn).toBe(false);
	});

	it('is gone after sign-out, also if an answer was still on its way', async () => {
		api.answers[LIST] = unreachable;
		await nextPoll();
		expect(reports.error).not.toBeNull();
		const late = Promise.withResolvers<Response>();
		api.answers[LIST] = late.promise;
		await nextPoll();
		// What the layout does.
		stop();
		reports.stop();
		late.resolve(list(reportJson('A')));
		await nextPoll();
		expect([ids(), reports.loaded, reports.error]).toEqual([[], false, null]);
		expect(api.count(LIST)).toBe(3);
	});
});

describe('one report', () => {
	it('gets its times as dates', () => {
		const time = '2026-11-27T01:43:00.000Z';
		const doc = toReportDoc(reportJson('A', { verifiedAt: time, analysisUpdatedAt: time }));
		expect(doc.createdAt).toEqual(new Date('2026-11-27T01:00:00.000Z'));
		expect([doc.verifiedAt, doc.analysisUpdatedAt]).toEqual([new Date(time), new Date(time)]);
		expect(doc.resolvedAt).toBeNull();
	});

	it('needs a manual check when its photo check failed or timed out', () => {
		const updatedAt = '2026-11-27T01:00:00.000Z';
		const reason = (analysisStatus: 'pending' | 'done' | 'failed' | 'checked' | null, after = 0) =>
			manualCheckReason(
				toReportDoc(
					reportJson('A', {
						analysisStatus,
						analysisUpdatedAt: updatedAt,
						analysisError: analysisStatus === 'failed' ? 'The photo was too dark' : null
					})
				),
				Date.parse(updatedAt) + after
			);
		expect(reason('failed')).toBe('The photo was too dark');
		expect(reason('pending', ANALYSIS_TIMEOUT_MS)).toBeNull();
		expect(reason('pending', ANALYSIS_TIMEOUT_MS + 1)).toBe('Photo analysis timed out');
		for (const status of ['done', 'checked', null] as const)
			expect(reason(status, DAY_MS)).toBeNull();
	});
});
