// Changing reports from the dashboard: what's sent, what's shown after it, and what staff are told.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POLL_MS } from '#lib/poll.ts';
import {
	account,
	fakeApi,
	fakeReload,
	fakeTab,
	json,
	reportJson,
	signedOut,
	unreachable
} from '#lib/testing/browser.ts';
import { staff } from './auth.svelte.ts';
import { duplicates, PAUSE_MS } from './duplicates.svelte.ts';
import { queue } from './queue.svelte.ts';
import { reports, type ReportJson } from './reports.svelte.ts';

vi.mock('$app/env/public', () => ({ PUBLIC_API_URL: '' }));

const LIST = 'GET /api/staff/reports';
const at = (route: string) => `POST /api/staff/reports/${route}`;
const issue = (id: string) => queue.items.find((i) => i.id === id)!;

const A = reportJson('A', {
	reportCount: 3,
	status: 'verified',
	statusNote: 'Crew on the way',
	confirmFixed: 2,
	createdAt: '2026-11-20T01:00:00.000Z'
});
const B = reportJson('B', {
	mergedInto: 'A',
	mergeScore: 0.8,
	mergedByName: 'Ben Reyes',
	status: 'verified',
	statusNote: 'Crew on the way',
	analysisStatus: 'failed'
});
/** Another issue, in duplicate review. */
const C = reportJson('C', { imageScores: { A: 0.9 }, notDuplicateOf: ['A'] });
const LISTED = [C, B, A];

const list = (...items: ReportJson[]) => json({ reports: items });
/** What the API answers a change with: the reports it changed, without what only the list has. */
const changed = (...items: ReportJson[]) =>
	json({
		reports: items.map((report) => {
			const answer: Partial<ReportJson> = { ...report };
			delete answer.imageScores;
			delete answer.notDuplicateOf;
			delete answer.mergedByName;
			return answer;
		})
	});
const refused = (message: string, code = 'MERGED', status = 409) => json({ code, message }, status);

let api: ReturnType<typeof fakeApi>;
let tab: ReturnType<typeof fakeTab>;
let stop: () => void;
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(async () => {
	vi.useFakeTimers({ now: new Date('2026-11-27T02:00:00.000Z') });
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	tab = fakeTab();
	api = fakeApi({
		'POST /api/auth/sign-in/email': json({}),
		'GET /api/me': json(account('staff')),
		[LIST]: list(...LISTED)
	});
	Object.assign(queue, { drafts: {}, reasons: {}, removingIssueId: null, feedback: null });
	await staff.signIn('ana@lgu.gov.ph', 'secret');
	reports.now = Date.now();
	stop = reports.start();
	await settle();
});
afterEach(() => {
	stop();
	reports.stop();
	expect(queue.saving).toEqual({});
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

/** Every action: its route, what it sends, how to do it, what the API answers, and what it says. */
const actions = [
	{
		route: 'A/status',
		body: { status: 'in_progress', removed: false },
		act: () => queue.setStatus('A', 'In progress'),
		answer: [
			{ ...A, status: 'in_progress' },
			{ ...B, status: 'in_progress' }
		],
		done: 'Status set to In progress on A.',
		what: 'update the status of A',
		shown: () => [issue('A').status, reports.byId('B')!.status],
		result: ['In progress', 'in_progress']
	},
	{
		route: 'A/severity',
		body: { severity: 4 },
		act: () => queue.setSeverity('A', '4 · Major: affects traffic'),
		answer: [{ ...A, severity: 4 }, B],
		done: null,
		what: 'save the severity of A',
		shown: () => issue('A').severityScore,
		result: 4
	},
	{
		route: 'A/note',
		body: { note: 'Fixed by Friday', removed: false },
		act: () => {
			queue.setDraft('A', ' Fixed by Friday ');
			return queue.sendUpdate('A');
		},
		answer: [
			{ ...A, statusNote: 'Fixed by Friday' },
			{ ...B, statusNote: 'Fixed by Friday' }
		],
		done: 'Update sent to all 3 reporters on A.',
		what: 'send the update on A',
		shown: () => reports.docs.map((d) => d.statusNote),
		result: [null, 'Fixed by Friday', 'Fixed by Friday']
	},
	{
		route: 'A/remove',
		body: { reason: 'Not a road problem' },
		act: () => queue.removeIssue('A', ' Not a road problem '),
		answer: [
			{ ...A, status: 'removed', statusNote: 'Not a road problem' },
			{ ...B, status: 'removed', statusNote: 'Not a road problem' }
		],
		done: 'Removed A and its 1 merged report. It’s off the queue now; you can restore it from All reports.',
		what: 'remove A',
		shown: () => [issue('A').status, queue.filteredItems.map((i) => i.id)],
		result: ['Removed', ['C']]
	},
	{
		route: 'A/restore',
		body: undefined,
		act: () => queue.restoreIssue('A'),
		answer: [
			{ ...A, status: 'received', statusNote: null },
			{ ...B, status: 'received', statusNote: null }
		],
		done: 'Restored A.',
		what: 'restore A',
		shown: () => issue('A').status,
		result: 'Received'
	},
	{
		route: 'A/keep-open',
		body: { seen: 2 },
		act: () => queue.dismissLooksFixed('A'),
		answer: [{ ...A, fixReviewedCount: 2 }, B],
		done: 'Kept A open; the “Looks fixed” answers are marked as reviewed.',
		what: 'keep A open',
		shown: () => issue('A').unreviewedFixed,
		result: 0
	},
	{
		route: 'A/photos-checked',
		body: undefined,
		act: () => queue.markPhotosChecked('A'),
		answer: [A, { ...B, analysisStatus: 'checked' }],
		done: 'Marked the photos on A as checked.',
		what: 'mark the photos on A as checked',
		shown: () => issue('A').manualChecks,
		result: []
	},
	{
		route: 'A/unmerge',
		body: { reportId: 'B' },
		act: () => queue.unmergeReport('A', 'B'),
		answer: [
			{ ...A, reportCount: 2 },
			{ ...B, mergedInto: null, mergeScore: null, status: 'received', statusNote: null }
		],
		done: 'Unmerged B from A.',
		what: 'unmerge B from A',
		shown: () => [issue('A').reports, issue('A').reportItems.length, issue('B')?.status],
		result: [2, 1, 'Received']
	}
] satisfies {
	route: string;
	body: object | undefined;
	act: () => Promise<unknown>;
	answer: ReportJson[];
	done: string | null;
	what: string;
	shown: () => unknown;
	result: unknown;
}[];

describe.each(actions)('$route', ({ route, body, act, answer, done, what, shown, result }) => {
	it('is sent, and shown with the message once the API has saved it', async () => {
		const saved = Promise.withResolvers<Response>();
		api.answers[at(route)] = saved.promise;
		const before = shown();
		const acting = act();
		expect(queue.saving.A?.action).toBe(route.split('/')[1]);
		await settle();
		// Nothing is claimed while it's only been sent.
		expect([queue.feedback, shown()]).toEqual([null, before]);
		api.answers[LIST] = list(C, ...answer);
		saved.resolve(changed(...answer));
		await acting;
		expect(queue.feedback).toBe(done);
		expect(shown()).toEqual(result);
		expect(queue.saving).toEqual({});
		const call = api.calls.find((c) => c.route === at(route))!;
		expect(call.body).toEqual(body);
		expect(call.init.headers).toMatchObject({ 'x-expected-user': 'u1' });
	});

	it('isn’t sent twice', async () => {
		api.answers[at(route)] = changed(...answer);
		await Promise.all([act(), act()]);
		expect(api.count(at(route))).toBe(1);
		expect(queue.feedback).toBe(done);
	});

	it('that’s refused says why, and loads what’s true now', async () => {
		api.answers[at(route)] = refused('A was merged into C.');
		api.answers[LIST] = list(C, { ...B, mergedInto: 'C' }, { ...A, mergedInto: 'C' });
		const before = reports.docs;
		await act();
		expect(queue.feedback).toBe(`Couldn’t ${what}: A was merged into C.`);
		expect(reports.docs).toBe(before);
		await settle();
		expect(queue.items.map((i) => i.id)).toEqual(['C']);
	});

	it.each([
		['the server didn’t answer', unreachable],
		['something went wrong on the server', () => refused('Oops.', 'INTERNAL', 500)],
		['something went wrong on the server', () => new Response('<html>', { status: 502 })],
		['something went wrong on the server', () => json({})]
	])('without an answer says that it may have been saved (%s)', async (why, failing) => {
		api.answers[at(route)] = failing;
		api.answers[LIST] = list(C, ...answer);
		await act();
		expect(queue.feedback).toBe(
			`Tried to ${what}, but ${why}, so it may or may not have been saved. Check what this page shows once it has refreshed before you try again.`
		);
		await settle();
		expect(shown()).toEqual(result);
	});
});

describe('what the page shows after a change', () => {
	const resolvedA = { ...A, status: 'resolved' as const };
	const resolvedB = { ...B, status: 'resolved' as const };

	it('keeps what only the list has', async () => {
		api.answers[at('C/status')] = changed({ ...C, status: 'verified' });
		await queue.setStatus('C', 'Verified');
		expect(reports.byId('C')).toMatchObject({
			status: 'verified',
			imageScores: { A: 0.9 },
			notDuplicateOf: ['A']
		});
		api.answers[at('A/status')] = changed(resolvedA, resolvedB);
		await queue.setStatus('A', 'Resolved');
		expect(issue('A').reportItems[1].mergedBy).toBe('Ben Reyes');
		// None of that takes loading the whole list again.
		await settle();
		expect(api.count(LIST)).toBe(1);
		expect(reports.docs.map((d) => d.id)).toEqual(['C', 'B', 'A']);
	});

	it('isn’t undone by a list that was asked for before it', async () => {
		const old = Promise.withResolvers<Response>();
		api.answers[LIST] = old.promise;
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(api.count(LIST)).toBe(2);
		api.answers[at('A/status')] = changed(resolvedA, resolvedB);
		api.answers[LIST] = list(C, resolvedB, resolvedA);
		await queue.setStatus('A', 'Resolved');
		expect(api.count(LIST)).toBe(3);
		old.resolve(list(...LISTED));
		await settle();
		expect(issue('A').status).toBe('Resolved');
	});

	it('isn’t undone by such a list while the tab is hidden either', async () => {
		const old = Promise.withResolvers<Response>();
		api.answers[LIST] = old.promise;
		await vi.advanceTimersByTimeAsync(POLL_MS);
		tab.setHidden(true);
		api.answers[at('A/status')] = changed(resolvedA, resolvedB);
		await queue.setStatus('A', 'Resolved');
		old.resolve(list(...LISTED));
		await settle();
		expect(issue('A').status).toBe('Resolved');
	});

	it('is loaded again if a list came in while it was being saved', async () => {
		const saved = Promise.withResolvers<Response>();
		api.answers[at('A/status')] = saved.promise;
		const acting = queue.setStatus('A', 'Resolved');
		// A colleague reopened it after this change, and the list has that already.
		api.answers[LIST] = list(C, B, { ...A, status: 'in_progress' });
		await vi.advanceTimersByTimeAsync(POLL_MS / 2);
		tab.comeOnline();
		await settle();
		saved.resolve(changed(resolvedA, resolvedB));
		await acting;
		await settle();
		expect(issue('A').status).toBe('In progress');
	});

	it('follows a colleague who puts it back as it was', async () => {
		api.answers[at('A/status')] = changed(resolvedA, resolvedB);
		await queue.setStatus('A', 'Resolved');
		expect(issue('A').status).toBe('Resolved');
		// The same list, word for word, as the last one that was loaded.
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(issue('A').status).toBe('Verified');
	});

	it('has reports that a colleague merged into the issue meanwhile, and loads the rest', async () => {
		const D = reportJson('D', { mergedInto: 'A', mergedByName: 'Carla' });
		api.answers[at('A/severity')] = changed({ ...A, severity: 1 }, B, D);
		api.answers[LIST] = list(D, C, B, { ...A, severity: 1 });
		await queue.setSeverity('A', '1 · Low: intermittent');
		expect(issue('A').reportItems.map((r) => [r.id, r.mergedBy])).toContainEqual(['D', '—']);
		await settle();
		expect(issue('A').reportItems.map((r) => [r.id, r.mergedBy])).toContainEqual(['D', 'Carla']);
	});

	it('never suggests merging a report that was just unmerged', async () => {
		// Without C, A is the best match.
		api.answers[LIST] = list(B, A);
		await vi.advanceTimersByTimeAsync(POLL_MS);
		const split = { ...B, mergedInto: null, notDuplicateOf: ['A'] };
		api.answers[at('A/unmerge')] = changed(A, split);
		const loading = Promise.withResolvers<Response>();
		api.answers[LIST] = loading.promise;
		await queue.unmergeReport('A', 'B');
		const matches = () =>
			duplicates.suggestions.map((s) => `${s.newReport.code} ${s.existingGroup.code}`);
		expect(matches()).not.toContain('B A');
		loading.resolve(list(split, A));
		await settle();
		expect(reports.byId('B')!.notDuplicateOf).toEqual(['A']);
		expect(matches()).not.toContain('B A');
	});

	it('is loaded again for a report that’s back in review, for its possible duplicates', async () => {
		const removed = { ...C, status: 'removed' as const, imageScores: {}, notDuplicateOf: [] };
		api.answers[LIST] = list(removed, B, A);
		await vi.advanceTimersByTimeAsync(POLL_MS);
		api.answers[at('C/restore')] = changed(C);
		api.answers[LIST] = list(...LISTED);
		await queue.restoreIssue('C');
		await settle();
		expect(reports.byId('C')).toMatchObject({ imageScores: { A: 0.9 }, notDuplicateOf: ['A'] });
	});

	it('is loaded again if a colleague had unmerged a report, which isn’t counted', async () => {
		const removed = { status: 'removed', statusNote: 'Spam' } as const;
		api.answers[at('A/remove')] = changed({ ...A, ...removed });
		api.answers[LIST] = list(C, { ...B, mergedInto: null }, { ...A, ...removed });
		await queue.removeIssue('A', 'Spam');
		expect(queue.feedback).toMatch(/^Removed A\. /);
		await settle();
		expect(queue.filteredItems.map((i) => i.id)).toContain('B');
	});

	it('is right when changes to two issues are answered out of order', async () => {
		const [first, second] = [Promise.withResolvers<Response>(), Promise.withResolvers<Response>()];
		api.answers[at('A/status')] = first.promise;
		api.answers[at('C/status')] = second.promise;
		const acting = [queue.setStatus('A', 'Resolved'), queue.setStatus('C', 'Verified')];
		second.resolve(changed({ ...C, status: 'verified' }));
		await acting[1];
		expect(Object.keys(queue.saving)).toEqual(['A']);
		api.answers[LIST] = list({ ...C, status: 'verified' }, B, A);
		api.answers[at('C/severity')] = refused('That report no longer exists.', 'NOT_FOUND', 404);
		await queue.setSeverity('C', '1 · Low: intermittent');
		first.resolve(changed(resolvedA, resolvedB));
		await acting[0];
		expect([issue('A').status, issue('C').status]).toEqual(['Resolved', 'Verified']);
		// No message hides another.
		expect(queue.feedback?.split('\n')).toEqual([
			'Status set to Verified on C.',
			'Couldn’t save the severity of C: That report no longer exists.',
			'Status set to Resolved on A.'
		]);
	});

	it('takes one change to an issue at a time', async () => {
		const saved = Promise.withResolvers<Response>();
		api.answers[at('A/status')] = saved.promise;
		const acting = queue.setStatus('A', 'Resolved');
		await queue.setSeverity('A', '1 · Low: intermittent');
		expect(api.count(at('A/severity'))).toBe(0);
		saved.resolve(changed(resolvedA, resolvedB));
		await acting;
		api.answers[at('A/severity')] = changed({ ...resolvedA, severity: 1 }, resolvedB);
		await queue.setSeverity('A', '1 · Low: intermittent');
		expect(issue('A').severityScore).toBe(1);
	});

	it('still says how it went after they left the issue', async () => {
		queue.openIssue('A');
		api.answers[at('A/status')] = unreachable;
		await queue.setStatus('A', 'Resolved');
		queue.closeIssue();
		expect(queue.feedback).toMatch('may or may not have been saved');
		queue.openIssue('C');
		expect(queue.feedback).toBeNull();
	});

	it('keeps what it said when they open another issue while a change is being saved', async () => {
		const saved = Promise.withResolvers<Response>();
		api.answers[at('A/status')] = saved.promise;
		const acting = queue.setStatus('A', 'Resolved');
		api.answers[at('C/severity')] = refused('Oops.');
		await queue.setSeverity('C', '1 · Low: intermittent');
		queue.openIssue('A');
		saved.resolve(changed(resolvedA, resolvedB));
		await acting;
		expect(queue.feedback?.split('\n')).toEqual([
			'Couldn’t save the severity of C: Oops.',
			'Status set to Resolved on A.'
		]);
	});

	it('leaves the page alone when they signed out before the answer', async () => {
		const saved = Promise.withResolvers<Response>();
		api.answers[at('A/status')] = saved.promise;
		const acting = queue.setStatus('A', 'Resolved');
		stop();
		reports.stop();
		saved.resolve(changed(resolvedA, resolvedB));
		await acting;
		expect(reports.docs).toEqual([]);
	});

	it('is right when they signed out and in again before the answer', async () => {
		const saved = Promise.withResolvers<Response>();
		api.answers[at('A/remove')] = saved.promise;
		const acting = queue.removeIssue('A', 'Spam');
		stop();
		reports.stop();
		stop = reports.start();
		await settle();
		const removed = { status: 'removed', statusNote: 'Spam' } as const;
		saved.resolve(changed({ ...A, ...removed }, { ...B, ...removed }));
		await acting;
		expect(queue.feedback).toMatch(/^Removed A and its 1 merged report\. /);
		expect(issue('A').status).toBe('Removed');
	});

	it.each(['resolved', 'removed'] as const)(
		'doesn’t say an issue is open that’s %s',
		async (status) => {
			api.answers[at('A/keep-open')] = changed({ ...A, status }, { ...B, status });
			await queue.dismissLooksFixed('A');
			expect(queue.feedback).toBe(
				`A had already been ${status}, so it isn’t open. Change its status to open it again.`
			);
		}
	);
});

describe('an update to residents', () => {
	it('stays, if it couldn’t be sent, until it is', async () => {
		queue.setDraft('A', 'Fixed by Friday');
		api.answers[at('A/note')] = unreachable;
		await queue.sendUpdate('A');
		expect(issue('A')).toMatchObject({
			residentUpdate: 'Fixed by Friday',
			unsentUpdate: { current: 'Crew on the way' }
		});
		api.answers[at('A/note')] = changed({ ...A, statusNote: 'Fixed by Friday' }, B);
		await queue.sendUpdate('A');
		expect(queue.drafts).toEqual({});
		// So a colleague's next one shows.
		api.answers[LIST] = list(C, B, { ...A, statusNote: 'Fixed now' });
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(issue('A').residentUpdate).toBe('Fixed now');
	});

	it('makes way for a colleague’s next one if it was sent without an answer', async () => {
		queue.setDraft('A', 'Fixed by Friday ');
		api.answers[at('A/note')] = unreachable;
		api.answers[LIST] = list(C, B, { ...A, statusNote: 'Fixed by Friday' });
		await queue.sendUpdate('A');
		await settle();
		api.answers[LIST] = list(C, B, { ...A, statusNote: 'Postponed' });
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(issue('A')).toMatchObject({ residentUpdate: 'Postponed', unsentUpdate: null });
	});

	it('keeps a space they just typed when a list comes in', async () => {
		queue.setDraft('A', 'Crew on the way ');
		queue.setDraft('C', ' ');
		api.answers[LIST] = list(C, A);
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(reports.docs).toHaveLength(2);
		expect([issue('A').residentUpdate, issue('C').residentUpdate]).toEqual([
			'Crew on the way ',
			' '
		]);
	});

	it.each([
		['Crew on the way', 'Crew on the way '],
		[null, ' ']
	])('makes way for a colleague’s next one if it’s %j with a space added', async (now, text) => {
		api.answers[LIST] = list(C, B, { ...A, statusNote: now });
		await vi.advanceTimersByTimeAsync(POLL_MS);
		queue.setDraft('A', text);
		api.answers[LIST] = list(C, B, { ...A, statusNote: 'Postponed' });
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(issue('A')).toMatchObject({ residentUpdate: 'Postponed', unsentUpdate: null });
	});

	it('keeps what they went on writing while it was being sent', async () => {
		queue.setDraft('A', 'Fixed by Friday');
		const saved = Promise.withResolvers<Response>();
		api.answers[at('A/note')] = saved.promise;
		const sending = queue.sendUpdate('A');
		queue.setDraft('A', 'Fixed by Friday. Sorry!');
		saved.resolve(changed({ ...A, statusNote: 'Fixed by Friday' }, B));
		await sending;
		expect(issue('A')).toMatchObject({
			residentUpdate: 'Fixed by Friday. Sorry!',
			unsentUpdate: { current: 'Fixed by Friday', outdated: false }
		});
	});

	it('isn’t sent if it hasn’t changed, as nobody would be told', async () => {
		await queue.sendUpdate('A');
		queue.setDraft('A', 'Crew on the way ');
		await queue.sendUpdate('A');
		expect(queue.feedback).toBe('This update on A was already sent, so it wasn’t sent again.');
		expect(api.count(at('A/note'))).toBe(0);
	});

	it('is sent unchanged if a merged report has another one', async () => {
		api.answers[LIST] = list(C, { ...B, statusNote: 'Thanks' }, A);
		await vi.advanceTimersByTimeAsync(POLL_MS);
		api.answers[at('A/note')] = changed(A, B);
		await queue.sendUpdate('A');
		expect(queue.feedback).toBe('Update sent to all 3 reporters on A.');
	});

	it('says so in the singular for a single reporter', async () => {
		queue.setDraft('C', 'Fixed by Friday');
		api.answers[at('C/note')] = changed({ ...C, statusNote: 'Fixed by Friday' });
		await queue.sendUpdate('C');
		expect(queue.feedback).toBe('Update sent to the reporter on C.');
	});

	it('needs text', async () => {
		queue.setDraft('A', '  ');
		await queue.sendUpdate('A');
		expect(queue.feedback).toBe('Write an update before sending it.');
		expect(api.count(at('A/note'))).toBe(0);
	});
});

describe('a removal', () => {
	it('needs a reason first', async () => {
		await queue.setStatus('A', 'Removed');
		expect(queue.removingIssueId).toBe('A');
		expect(await queue.removeIssue('A', ' ')).toBe(false);
		expect(queue.feedback).toBe('Give a reason for removing it; reporters will see it.');
		expect(api.calls.some((c) => c.route.startsWith('POST /api/staff'))).toBe(false);
	});

	it('closes the form once it’s saved, but not one opened for another issue meanwhile', async () => {
		queue.removingIssueId = 'A';
		queue.reasons = { A: 'Spam', C: 'Also spam' };
		const saved = Promise.withResolvers<Response>();
		api.answers[at('A/remove')] = saved.promise;
		const removing = queue.removeIssue('A', 'Spam');
		queue.removingIssueId = 'C';
		saved.resolve(changed({ ...A, status: 'removed', statusNote: 'Spam' }));
		expect(await removing).toBe(true);
		expect([queue.removingIssueId, queue.reasons]).toEqual(['C', { C: 'Also spam' }]);

		api.answers[at('C/remove')] = refused('That report no longer exists.', 'NOT_FOUND', 404);
		expect(await queue.removeIssue('C', 'Also spam')).toBe(false);
		expect([queue.removingIssueId, queue.reasons]).toEqual(['C', { C: 'Also spam' }]);
	});

	it('that isn’t on the page yet isn’t undone or explained otherwise, and nothing typed is lost', async () => {
		const removed = { status: 'removed', statusNote: 'Private road' } as const;
		const message = 'A has been removed. Restore it first if it’s still a problem.';
		api.answers[at('A/note')] = () => refused(message, 'REMOVED');
		api.answers[at('A/status')] = () => refused(message, 'REMOVED');
		queue.setDraft('A', 'Asphalt on Friday');
		await queue.setStatus('A', 'In progress');
		expect(queue.feedback).toBe(`Couldn’t update the status of A: ${message}`);
		api.answers[LIST] = list(C, { ...B, ...removed }, { ...A, ...removed });
		await queue.sendUpdate('A');
		expect(queue.feedback).toBe(`Couldn’t send the update on A: ${message}`);
		await settle();
		expect(issue('A')).toMatchObject({
			status: 'Removed',
			residentUpdate: 'Asphalt on Friday',
			unsentUpdate: { current: 'Private road', outdated: true }
		});

		// Now that they see it, they can do either.
		api.answers[at('A/note')] = changed({ ...A, ...removed, statusNote: 'Asphalt on Friday' });
		await queue.sendUpdate('A');
		api.answers[at('A/status')] = changed(A, B);
		await queue.setStatus('A', 'Verified');
		expect(queue.feedback).toBe('Restored A and set its status to Verified.');
		const sent = api.calls.filter((c) => c.route.startsWith(at('A/'))).map((c) => c.body);
		expect(sent).toEqual([
			{ status: 'in_progress', removed: false },
			{ note: 'Asphalt on Friday', removed: false },
			{ note: 'Asphalt on Friday', removed: true },
			{ status: 'verified', removed: true }
		]);
	});

	it('says so when a colleague had removed it already, with their reason', async () => {
		const removed = { status: 'removed', statusNote: 'Double entry' } as const;
		api.answers[at('A/remove')] = changed({ ...A, ...removed }, { ...B, ...removed });
		expect(await queue.removeIssue('A', 'Spam')).toBe(true);
		expect(queue.feedback).toBe(
			'A had already been removed, so your reason wasn’t used. Reporters see: “Double entry”'
		);
	});
});

describe('a decision on a possible duplicate', () => {
	const G = reportJson('G', {
		reportCount: 2,
		status: 'verified',
		createdAt: '2026-11-20T01:00:00.000Z'
	});
	const H = reportJson('H', { mergedInto: 'G', mergedByName: 'Ben Reyes' });
	/** Under review, and has a report of its own. */
	const R = reportJson('R', {
		reportCount: 2,
		imageScores: { G: 0.9 },
		createdAt: '2026-11-22T01:00:00.000Z'
	});
	const K = reportJson('K', { mergedInto: 'R', mergedByName: 'Carla' });
	/** Newer, and looks like R. */
	const S = reportJson('S', { imageScores: { R: 0.95, G: 0.7 } });
	const before = [S, K, R, H, G];

	const inG = { mergedInto: 'G', status: 'verified' } as const;
	const merged = {
		G: { ...G, reportCount: 4 },
		R: { ...R, ...inG, reportCount: 1, mergeScore: 0.9, mergedByName: 'Ana Cruz', imageScores: {} },
		K: { ...K, ...inG }
	};
	/** Each one: what the API answers, the list after it, and what's suggested then. */
	const decisions: {
		decision: 'confirmed' | 'rejected' | 'recurrence';
		answer: ReportJson[];
		after: ReportJson[];
		what: string;
		done: string;
		suggested: string[];
	}[] = [
		{
			decision: 'confirmed',
			answer: [merged.G, merged.R, merged.K],
			after: [{ ...S, imageScores: { G: 0.95 } }, merged.K, merged.R, H, merged.G],
			what: 'merge R into G',
			done: 'Merged R into G.',
			suggested: ['S->G']
		},
		{
			decision: 'rejected',
			answer: [],
			after: [S, K, { ...R, notDuplicateOf: ['G'] }, H, G],
			what: 'mark R as not a duplicate of G',
			done: 'Marked R as not a duplicate of G.',
			suggested: ['S->R']
		},
		{
			decision: 'recurrence',
			answer: [{ ...R, recurrenceOf: 'G' }],
			after: [S, K, { ...R, recurrenceOf: 'G', imageScores: {} }, H, G],
			what: 'flag R as a recurrence of G',
			done: 'Flagged R as a recurrence of G.',
			suggested: ['S->R']
		}
	];

	const ROUTE = at('R/duplicate-decision');
	const show = () => duplicates.show(duplicates.currentIndex);
	const pause = () => vi.advanceTimersByTime(PAUSE_MS);
	const suggested = () => duplicates.suggestions.map((s) => s.id);
	beforeEach(async () => {
		duplicates.skipped.clear();
		api.answers[LIST] = list(...before);
		await vi.advanceTimersByTimeAsync(POLL_MS);
		duplicates.show(-1);
		duplicates.show(0);
		pause();
		expect(suggested()).toEqual(['R->G', 'S->R']);
	});

	describe.each(decisions)(
		'$decision',
		({ decision, answer, after, what, done, suggested: next }) => {
			it('is sent with the score they saw, and moves on once the API has saved it', async () => {
				const saved = Promise.withResolvers<Response>();
				api.answers[ROUTE] = saved.promise;
				const { combinedScore } = duplicates.current!.metrics;
				const deciding = duplicates.resolve(decision);
				await settle();
				show();
				expect(duplicates.current?.id).toBe('R->G');
				expect([duplicates.saving, queue.feedback]).toEqual([true, null]);
				api.answers[LIST] = list(...after);
				saved.resolve(changed(...answer));
				await deciding;
				// At once, and with the next list.
				show();
				expect(duplicates.current?.newReport.code).toBe('S');
				await settle();
				expect(suggested()).toEqual(next);
				expect([duplicates.saving, queue.feedback]).toEqual([false, done]);
				expect(api.calls.find((c) => c.route === ROUTE)!.body).toEqual({
					groupId: 'G',
					decision,
					combinedScore
				});
			});

			it('isn’t sent twice, and nothing else changes either group meanwhile', async () => {
				const saved = Promise.withResolvers<Response>();
				api.answers[ROUTE] = saved.promise;
				const deciding = duplicates.resolve(decision);
				await duplicates.resolve(decision);
				await duplicates.resolve('skipped');
				await queue.setStatus('R', 'Verified');
				await queue.setStatus('G', 'Resolved');
				// S may be a duplicate of R, which is changing.
				duplicates.show(1);
				pause();
				expect(duplicates.saving).toBe(true);
				await duplicates.resolve('rejected');
				expect(api.calls.filter((c) => c.route.startsWith('POST /api/staff'))).toHaveLength(1);
				api.answers[LIST] = list(...after);
				saved.resolve(changed(...answer));
				await deciding;
				expect(queue.feedback).toBe(done);
				// They had gone on to S, and still are there.
				show();
				expect(duplicates.current?.newReport.code).toBe('S');
				await settle();
			});

			it('isn’t made on the next one too by a second press', async () => {
				api.answers[ROUTE] = changed(...answer);
				api.answers[LIST] = list(...after);
				await duplicates.resolve(decision);
				show();
				expect(duplicates.current?.newReport.code).toBe('S');
				await duplicates.resolve(decision);
				expect(api.calls.filter((c) => c.route.startsWith('POST /api/staff'))).toHaveLength(1);
				expect([duplicates.saving, duplicates.ready]).toEqual([false, false]);
				pause();
				expect(duplicates.ready).toBe(true);
			});

			it('that’s refused says why, and loads what’s true now', async () => {
				const message = 'R has already been marked as a recurrence of X.';
				api.answers[ROUTE] = refused(message, 'REVIEWED');
				api.answers[LIST] = list(S, K, { ...R, recurrenceOf: 'X' }, H, G);
				await duplicates.resolve(decision);
				expect(queue.feedback).toBe(`Couldn’t ${what}: ${message}`);
				expect(suggested()).toContain('R->G');
				await settle();
				expect(suggested()).toEqual(['S->R']);
			});

			it('without an answer says that it may have been saved', async () => {
				api.answers[ROUTE] = unreachable;
				await duplicates.resolve(decision);
				expect(queue.feedback).toMatch(
					`Tried to ${what}, but the server didn’t answer, so it may or may not have been saved.`
				);
				// It wasn't, so they can try again.
				await settle();
				expect(suggested()).toContain('R->G');
				// Or it was.
				api.answers[LIST] = list(...after);
				await vi.advanceTimersByTimeAsync(POLL_MS);
				expect(suggested()).toEqual(next);
			});

			it('isn’t undone by a list that was asked for before it', async () => {
				const old = Promise.withResolvers<Response>();
				api.answers[LIST] = old.promise;
				await vi.advanceTimersByTimeAsync(POLL_MS);
				api.answers[ROUTE] = changed(...answer);
				api.answers[LIST] = list(...after);
				await duplicates.resolve(decision);
				old.resolve(list(...before));
				await settle();
				expect(suggested()).toEqual(next);
			});
		}
	);

	it('that merges moves everything to the group at once, and then what only the list has', async () => {
		const [merge] = decisions;
		api.answers[ROUTE] = changed(...merge.answer);
		api.answers[LIST] = list(...merge.after);
		await duplicates.resolve('confirmed');
		expect(queue.items.map((i) => i.id)).toEqual(['S', 'G']);
		const inGroup = () => issue('G').reportItems.map((r) => `${r.id} ${r.mergedBy}`);
		expect(issue('G').reports).toBe(4);
		expect(inGroup()).toEqual(['G —', 'R —', 'K Carla', 'H Ben Reyes']);
		await settle();
		expect(inGroup()).toEqual(['G —', 'R Ana Cruz', 'K Carla', 'H Ben Reyes']);
	});

	it('that a colleague made already works, and shows it', async () => {
		api.answers[ROUTE] = changed();
		api.answers[LIST] = list(...decisions[0].after);
		await duplicates.resolve('confirmed');
		expect(queue.feedback).toBe('Merged R into G.');
		await settle();
		expect(issue('G').reports).toBe(4);
	});

	it('that it isn’t one loads the list, as the answer is empty', async () => {
		duplicates.show(1);
		pause();
		api.answers[at('S/duplicate-decision')] = changed();
		api.answers[LIST] = list({ ...S, notDuplicateOf: ['R'] }, K, R, H, G);
		await duplicates.resolve('rejected');
		await settle();
		expect(reports.byId('S')?.notDuplicateOf).toEqual(['R']);
		// It may still be a duplicate of another group.
		expect(suggested()).toEqual(['R->G', 'S->G']);
	});

	it('waits for a change to one of the groups', async () => {
		const saved = Promise.withResolvers<Response>();
		api.answers[at('G/severity')] = saved.promise;
		const acting = queue.setSeverity('G', '1 · Low: intermittent');
		expect(duplicates.saving).toBe(true);
		await duplicates.resolve('confirmed');
		await queue.decideDuplicate('R', 'G', 'confirmed', 0.9);
		expect(api.count(ROUTE)).toBe(0);
		saved.resolve(changed({ ...G, severity: 1 }, H));
		await acting;
		expect(duplicates.saving).toBe(false);
	});
});

describe('who makes the change', () => {
	it('isn’t asked to type it again when their session ended', async () => {
		queue.setDraft('A', 'Fixed by Friday');
		queue.reasons.C = 'Spam';
		api.answers[at('A/note')] = signedOut();
		await queue.sendUpdate('A');
		expect(staff.signedIn).toBe(false);
		// What the layout does.
		stop();
		reports.stop();
		await staff.signIn('ana@lgu.gov.ph', 'secret');
		stop = reports.start();
		await settle();
		expect(queue.feedback).toBe('Couldn’t send the update on A: your session had ended.');
		expect(issue('A').residentUpdate).toBe('Fixed by Friday');
		expect(queue.reasons.C).toBe('Spam');
	});

	it('starts over when someone else signed in from another tab', async () => {
		const reload = fakeReload();
		api.answers['GET /api/me'] = json({ ...account('staff'), id: 'u2' });
		const message = 'Someone else signed in from this browser, so nothing was changed.';
		api.answers[at('A/status')] = refused(message, 'OTHER_USER');
		await queue.setStatus('A', 'Resolved');
		expect(queue.feedback).toBe(`Couldn’t update the status of A: ${message}`);
		expect(reload).toHaveBeenCalledOnce();
	});
});
