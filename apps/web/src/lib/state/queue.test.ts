// What the queue, All reports and Analytics make of the API's reports.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reportJson } from '#lib/testing/browser.ts';
import { analytics } from './analytics.svelte.ts';
import { queue } from './queue.svelte.ts';
import { reportList } from './report-list.svelte.ts';
import { DAY_MS, NOT_SAVED, reports, toReportDoc, type ReportDoc } from './reports.svelte.ts';

vi.mock('$app/env/public', () => ({ PUBLIC_API_URL: '' }));

const HOUR = DAY_MS / 24;
const NOW = new Date(2026, 10, 27, 12).getTime();
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR);
const report = (id: string, hoursAgo: number, extra: Partial<ReportDoc> = {}): ReportDoc => ({
	...toReportDoc(reportJson(id)),
	createdAt: at(hoursAgo),
	...extra
});
const issue = (id: string) => queue.items.find((i) => i.id === id)!;

beforeEach(() => {
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
	reports.now = NOW;
	queue.feedback = null;
	queue.drafts = {};
	reports.docs = [
		// A group of three people: the lead's count includes the merged report's.
		report('LEAD', 50, {
			reportCount: 3,
			description: ' Deep hole ',
			status: 'verified',
			verifiedAt: at(40),
			severity: 4,
			confirmFixed: 3,
			confirmStillThere: 1,
			fixReviewedCount: 1,
			statusNote: 'Crew on the way'
		}),
		report('CHILD', 60, {
			mergedInto: 'LEAD',
			mergeScore: 0.8,
			mergedByName: 'Ben Reyes',
			danger: true,
			status: 'verified',
			analysisStatus: 'failed'
		}),
		report('DONE', 100, { status: 'resolved', verifiedAt: at(94), resolvedAt: at(52) }),
		report('GONE', 10, { status: 'removed', statusNote: 'Not a road problem' })
	];
});

describe('the queue', () => {
	it('shows a group with everything its reports say', () => {
		expect(issue('LEAD')).toMatchObject({
			title: 'Deep hole',
			location: { latitude: 10.3157, longitude: 123.8854 },
			reports: 3,
			// From the merged report, which is older and marked as a danger.
			ageDays: 2,
			firstReportedLabel: 'first reported Nov 25 (2 days ago)',
			safetyImpact: 'High',
			manualChecks: [{ id: 'CHILD', reason: 'Photo analysis failed' }],
			severityScore: 4,
			unreviewedFixed: 2,
			residentUpdate: 'Crew on the way'
		});
		expect(issue('LEAD').reportItems).toEqual([
			{
				id: 'LEAD',
				code: 'LEAD',
				submitted: 'Nov 25, 10:00 AM',
				matchScore: 'First report',
				mergedBy: '—',
				canUnmerge: false
			},
			{
				id: 'CHILD',
				code: 'CHILD',
				submitted: 'Nov 25, 12:00 AM',
				matchScore: '0.80',
				mergedBy: 'Ben Reyes',
				canUnmerge: true
			}
		]);
	});

	it('lists open groups, and works out the median time to verify', () => {
		expect(queue.filteredItems.map((i) => i.id)).toEqual(['LEAD']);
		expect(queue.reportTotal).toBe(3);
		expect(queue.medianVerifyHours).toBe(8); // 10 h and 6 h
	});

	it('opens a resolved group again when someone in it said it’s still broken', () => {
		const child = report('C', 1, { mergedInto: 'DONE', status: 'in_progress' });
		reports.docs = [...reports.docs, child];
		expect(issue('DONE').status).toBe('In progress');
	});

	it('keeps an unsent update when the reports change', () => {
		queue.setDraft('LEAD', 'Fixed by Friday');
		reports.docs = reports.docs.map((d) => ({ ...d, statusNote: 'Changed by a colleague' }));
		expect(issue('LEAD').residentUpdate).toBe('Fixed by Friday');
	});
});

describe('actions that aren’t connected to the API yet', () => {
	it.each([
		['the status', () => queue.setStatus('LEAD', 'Resolved')],
		['the severity', () => queue.setSeverity('LEAD', '1 · Low: intermittent')],
		['an unmerge', () => queue.unmergeReport('LEAD', 'CHILD')],
		['a removal', () => queue.removeIssue('LEAD', 'Not a pothole')],
		['a restore', () => queue.restoreIssue('GONE')],
		['“keep open”', () => queue.dismissLooksFixed('LEAD')],
		['“photos checked”', () => queue.markPhotosChecked('LEAD')],
		['an update', () => queue.sendUpdate('LEAD')]
	])('say that %s wasn’t saved, and change nothing', async (_, act) => {
		const before = reports.docs;
		queue.setDraft('LEAD', 'Fixed by Friday');
		expect(await act()).not.toBe(true);
		expect(queue.feedback).toContain(NOT_SAVED);
		expect(reports.docs).toBe(before);
		expect(queue.drafts.LEAD).toBe('Fixed by Friday');
	});
});

describe('All reports', () => {
	it('has a row for every report, newest first', () => {
		expect(reportList.items.map((r) => [r.code, r.status, r.groupCode, r.matchScore])).toEqual([
			['GONE', 'Removed', null, 'First report'],
			['LEAD', 'Verified', 'LEAD', 'First report'],
			['CHILD', 'Duplicate', 'LEAD', '0.80'],
			['DONE', 'Resolved', null, 'First report']
		]);
		expect(reportList.items[1]).toMatchObject({
			submittedAt: 'Nov 25, 10:00 AM',
			gpsAccuracy: '±5 m',
			notes: 'Crew on the way'
		});
	});
});

describe('Analytics', () => {
	it('counts what isn’t removed, and times verifying and resolving', () => {
		analytics.window = '7d';
		expect(analytics.data).toMatchObject({
			totalReports: 3,
			mergeRatePct: 33,
			medianVerifyHours: '8.0 h',
			medianResolveDays: '2.0 d'
		});
		expect(analytics.data.categories[0]).toMatchObject({
			category: 'Road damage',
			reports: 3,
			groups: 2,
			verifiedRate: 100
		});
	});

	it('leaves reports resolved before the window out of the time to resolve', () => {
		reports.docs = [
			report('OLD', 400, { status: 'resolved', resolvedAt: at(7 * 24 + 1) }),
			report('REOPENED', 100, { status: 'in_progress' })
		];
		analytics.window = '7d';
		expect(analytics.data.medianResolveDays).toBe('—');
	});
});
