import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reportJson } from '#lib/testing/browser.ts';
import { duplicates, findSuggestions, PAUSE_MS } from './duplicates.svelte.ts';
import { queue } from './queue.svelte.ts';
import { DAY_MS, reports, toReportDoc, type ReportDoc } from './reports.svelte.ts';
import { DEFAULT_SETTINGS, settings } from './settings.svelte.ts';

vi.mock('$app/env/public', () => ({ PUBLIC_API_URL: '' }));

const NOW = Date.UTC(2026, 10, 27);

const report = (id: string, ageMs: number, extra: Partial<ReportDoc> = {}): ReportDoc => ({
	...toReportDoc(reportJson(id)),
	createdAt: new Date(NOW - ageMs),
	...extra
});

const ids = (docs: ReportDoc[]) => findSuggestions(docs, new Set()).map((s) => s.id);

const useSettings = (duplicates: Partial<typeof DEFAULT_SETTINGS.duplicates>) => {
	settings.current = {
		...DEFAULT_SETTINGS,
		duplicates: { ...DEFAULT_SETTINGS.duplicates, ...duplicates },
		updatedAt: null
	};
};
// Any pair inside the radius and window is suggested, unless a test sets the threshold.
beforeEach(() => useSettings({ windowDays: 30, threshold: 0 }));

describe('findSuggestions time window', () => {
	it('keeps a group whose gap rounds down to windowDays, drops one past it', () => {
		const resolved = { status: 'resolved' as const };
		expect(ids([report('R', 0), report('G', 30 * DAY_MS + 23 * 3_600_000, resolved)])).toEqual([
			'R->G'
		]);
		expect(ids([report('R', 0), report('G', 31 * DAY_MS, resolved)])).toEqual([]);
	});

	it('matches groups created at the same instant, whatever their order', () => {
		expect(ids([report('R', 0), report('G', 0)])).toEqual(['R->G', 'G->R']);
	});

	it('finds the in-window group past an older one of another category, oldest report first', () => {
		const docs = [
			report('NEW', 0),
			report('MID', 5 * DAY_MS, { category: 'drainage' }),
			report('OLD', 10 * DAY_MS, { status: 'resolved' }),
			report('ANCIENT', 100 * DAY_MS, { status: 'resolved' })
		];
		expect(ids(docs)).toEqual(['NEW->OLD']);
		// MID (another category) has nothing to match; a second road report lists after NEW.
		expect(ids([...docs, report('NEWEST', -DAY_MS)])).toEqual(['NEW->OLD', 'NEWEST->NEW']);
	});
});

describe('findSuggestions scores', () => {
	const best = (...docs: ReportDoc[]) => findSuggestions(docs, new Set())[0];
	const older = (id: string, extra: Partial<ReportDoc> = {}) =>
		report(id, DAY_MS, { status: 'resolved', ...extra });

	it('uses the photo score of the pair when there is one', () => {
		const near = older('A');
		const alike = older('B', { latitude: 10.3158 }); // 11 m away
		expect(best(report('R', 0), near, alike).existingGroup.code).toBe('A');
		const compared = report('R', 0, { imageScores: { A: 0.1, B: 0.9 } });
		expect(best(compared, near, alike)).toMatchObject({
			existingGroup: { code: 'B' },
			metrics: { imageSimilarity: 0.9, distanceMeters: 11 }
		});
	});

	it('never scores above 1, which the API refuses', () => {
		const twin = report('G', 0, { status: 'resolved' });
		// Added up, these make 1.0000000000000002.
		useSettings({ distanceWeight: 0.7, timeWeight: 0.3, imageWeight: 0.1, threshold: 0 });
		const compared = report('R', 0, { imageScores: { G: 1.0000001 } });
		expect(best(compared, twin).metrics.combinedScore).toBe(1);
		useSettings({ distanceWeight: 0.7, timeWeight: 0.3000001, threshold: 0 });
		expect(best(report('R', 0), twin).metrics.combinedScore).toBe(1);
	});

	it('leaves out groups staff said it isn’t a duplicate of, and reports already dealt with', () => {
		expect(best(report('R', 0, { notDuplicateOf: ['G'] }), older('G'))).toBeUndefined();
		expect(best(report('R', 0, { recurrenceOf: 'G' }), older('G'))).toBeUndefined();
		expect(best(report('R', 0, { mergedInto: 'G' }), older('G'))).toBeUndefined();
		expect(best(report('R', 0), older('G', { status: 'removed' }))).toBeUndefined();
	});

	it('draws the group where it is: north is up, east is right', () => {
		// 15 m, half the radius, is 10% of the drawing.
		const dot = (from: number, latitude: number, longitude: number) => {
			const r = report('R', 0, { latitude: from, longitude: 0 });
			return best(r, older('G', { latitude, longitude })).schematicCoords.groupDot;
		};
		expect(dot(10, 10 + 15 / 111_195, 0)).toEqual({ x: '50%', y: '41%' });
		// At 60° north, a degree of longitude is half as long as at the equator.
		expect(dot(60, 60, 30 / 111_195)).toEqual({ x: '60%', y: '51%' });
	});

	it('shows when, how exactly and by whom it was reported', () => {
		const morning = new Date(2026, 10, 27, 9, 43);
		const r = report('R', 0, { createdAt: morning, accuracy: 4.6, danger: true });
		const g = older('G', { createdAt: new Date(2026, 10, 26, 8, 0) });
		expect(best(r, g).newReport).toMatchObject({
			reportedAt: 'Nov 27, 9:43 AM',
			gpsAccuracy: 'GPS accuracy ±5 m',
			note: 'Resident marked: danger to people'
		});
		expect(best(r, g).existingGroup.firstReported).toBe('Nov 26');
		expect(best({ ...r, accuracy: 0 }, g).newReport.gpsAccuracy).toBe(
			'Location pinned on the map by the resident'
		);
	});
});

describe('going through the suggestions', () => {
	const group = report('G', 10 * DAY_MS, { status: 'resolved' });
	const show = () => duplicates.show(duplicates.currentIndex);
	/** What the page shows, "report number of total". */
	const shown = () => {
		show();
		const { current, displayNumber, totalCount } = duplicates;
		return `${current?.newReport.code} ${displayNumber} of ${totalCount}`;
	};

	const pause = () => vi.advanceTimersByTime(PAUSE_MS);

	beforeEach(() => {
		vi.useFakeTimers();
		duplicates.skipped.clear();
		duplicates.show(-1);
		reports.docs = [3, 2, 1].map((age) => report(`R${age}`, age * DAY_MS)).concat(group);
		duplicates.show(0);
		pause();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('stays on the same report when the list changes around it', () => {
		expect(shown()).toBe('R3 1 of 3');
		duplicates.previous();
		duplicates.previous();
		expect(shown()).toBe('R2 2 of 3');
		// A colleague merged the first one.
		reports.docs = reports.docs.filter((d) => d.id !== 'R3');
		expect(shown()).toBe('R2 1 of 2');
	});

	it('goes on with the next one when it’s skipped or dealt with, and back to the first', async () => {
		duplicates.previous();
		duplicates.previous();
		// Leaves no group to suggest R2 for.
		reports.docs = reports.docs.map((d) => (d.id === 'R2' ? { ...d, recurrenceOf: 'G' } : d));
		expect(shown()).toBe('R1 2 of 2');
		reports.docs = reports.docs.map((d) => (d.id === 'R1' ? { ...d, recurrenceOf: 'G' } : d));
		expect(shown()).toBe('R3 1 of 1');
		pause();
		await duplicates.resolve('skipped');
		expect(queue.feedback).toBe('Skipped R3 for now.');
		expect(shown()).toBe('undefined 0 of 0');
	});

	it('takes no decision on one that has only just appeared', async () => {
		const skip = async () => {
			await duplicates.resolve('skipped');
			show();
			return [...duplicates.skipped];
		};
		expect(await skip()).toEqual(['R3->G']);
		// The second press of a double click.
		vi.advanceTimersByTime(PAUSE_MS - 1);
		expect(duplicates.ready).toBe(false);
		expect(await skip()).toEqual(['R3->G']);
		// The pause starts over for another one, but not when a list comes in.
		duplicates.previous();
		expect(shown()).toBe('R1 2 of 2');
		vi.advanceTimersByTime(PAUSE_MS - 1);
		reports.docs = [...reports.docs];
		show();
		expect(duplicates.ready).toBe(false);
		vi.advanceTimersByTime(1);
		expect(duplicates.ready).toBe(true);
		expect(await skip()).toHaveLength(2);
	});

	it('keeps showing the same group when another one matches better meanwhile', async () => {
		const pair = () => {
			show();
			return duplicates.current?.id;
		};
		expect(pair()).toBe('R3->G');
		duplicates.activePhotoIndex = 2;
		const closer = report('H', 10 * DAY_MS, { status: 'resolved' });
		const compared = { imageScores: { G: 0.5, H: 0.9, R2: 0, R3: 0 } };
		reports.docs = reports.docs
			.map((d) => (d.id === 'R3' || d.id === 'R1' ? { ...d, ...compared } : d))
			.concat(closer);
		expect(duplicates.suggestions[0].id).toBe('R3->H');
		expect(pair()).toBe('R3->G');
		expect(duplicates.current?.metrics.imageSimilarity).toBe(0.5);
		expect(duplicates.activePhotoIndex).toBe(2);

		// Then the other one, from its first photo.
		await duplicates.resolve('skipped');
		expect([pair(), duplicates.activePhotoIndex]).toEqual(['R3->H', 0]);
		// Another report starts with its best match.
		duplicates.previous();
		expect(pair()).toBe('R1->H');
		// It can't stay when the group is gone.
		reports.docs = reports.docs.filter((d) => d.id !== 'H');
		expect(pair()).toBe('R1->G');
	});
});
