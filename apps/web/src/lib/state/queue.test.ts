// What the queue, All reports and Analytics make of the API's reports. Changes to them are in
// report-actions.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reportJson } from '#lib/testing/browser.ts';
import { analytics } from './analytics.svelte.ts';
import { queue } from './queue.svelte.ts';
import { reportList } from './report-list.svelte.ts';
import { DAY_MS, reports, toReportDoc, type ReportDoc } from './reports.svelte.ts';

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

	it('keeps an unsent update when the reports change, and says that they did', () => {
		expect(issue('LEAD').unsentUpdate).toBeNull();
		queue.setDraft('LEAD', 'Fixed by Friday');
		expect(issue('LEAD')).toMatchObject({
			residentUpdate: 'Fixed by Friday',
			unsentUpdate: { current: 'Crew on the way', outdated: false }
		});
		reports.docs = reports.docs.map((d) => ({ ...d, statusNote: 'Changed by a colleague' }));
		queue.setDraft('LEAD', 'Fixed by Monday');
		expect(issue('LEAD')).toMatchObject({
			residentUpdate: 'Fixed by Monday',
			unsentUpdate: { current: 'Changed by a colleague', outdated: true }
		});
		queue.discardDraft('LEAD');
		expect(issue('LEAD')).toMatchObject({
			residentUpdate: 'Changed by a colleague',
			unsentUpdate: null
		});
	});

	it('has no unsent update once the text is back to what residents see', () => {
		queue.setDraft('LEAD', 'Crew on the way ');
		expect(issue('LEAD')).toMatchObject({ residentUpdate: 'Crew on the way ', unsentUpdate: null });
		queue.setDraft('LEAD', 'Crew on the way');
		expect(queue.drafts).toEqual({});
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
