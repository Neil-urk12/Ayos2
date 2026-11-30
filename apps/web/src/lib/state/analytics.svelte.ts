import { queue } from './queue.svelte.ts';
import {
	categoryLabels,
	DAY_MS,
	formatDay,
	reports,
	type CategoryCode,
	type ReportDoc
} from './reports.svelte.ts';
import { csvCell } from './report-list.svelte.ts';
import { settings } from './settings.svelte.ts';

export type TimeWindow = '7d' | '30d' | '90d';

export interface CategoryMetric {
	category: string;
	reports: number;
	groups: number;
	avgScore: number;
	verifiedRate: number; // 0–100
}

export interface BarangayMetric {
	barangay: string;
	reports: number;
	criticalGroups: number;
	avgAgeDays: number;
}

export interface DailyVolumePoint {
	label: string;
	received: number;
	verified: number;
}

interface WindowDataset {
	totalReports: number;
	reportsDelta: string;
	mergeRatePct: number;
	medianVerifyHours: string;
	medianResolveDays: string;
	categories: CategoryMetric[];
	barangays: BarangayMetric[];
	trend: DailyVolumePoint[];
}

const WINDOW_DAYS: Record<TimeWindow, number> = { '7d': 7, '30d': 30, '90d': 90 };

/** Trend bucket size per window: 7 × 1 day, 5 × 6 days, 6 × 15 days. */
const BUCKET_DAYS: Record<TimeWindow, number> = { '7d': 1, '30d': 6, '90d': 15 };

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Staff have checked it: any status past 'received'. */
const isVerified = (d: ReportDoc) => d.status !== 'received' || d.verifiedAtTs !== undefined;

/** The issue group a report belongs to (its lead report id). */
const groupId = (d: ReportDoc) => d.mergedInto ?? d.id;

function median(values: number[]) {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const pct = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 100));

const average = (values: number[]) =>
	values.length === 0 ? 0 : Math.round(values.reduce((s, v) => s + v, 0) / values.length);

/**
 * When a report was resolved: resolvedAtTs, or for reports resolved before that field
 * existed, the "Nov 15" resolvedOn text read as the first such date after creation.
 */
function resolvedAt(d: ReportDoc): Date | undefined {
	if (d.resolvedAtTs) return d.resolvedAtTs;
	const match = d.resolvedOn?.match(/^([A-Z][a-z]{2}) (\d{1,2})$/);
	if (!match) return undefined;
	const month = months.indexOf(match[1]);
	if (month < 0) return undefined;
	const at = (year: number) => new Date(year, month, Number(match[2]), 23, 59);
	const year = d.createdAt.getFullYear();
	return at(year) < d.createdAt ? at(year + 1) : at(year);
}

function compute(window: TimeWindow, allDocs: ReportDoc[], now: number): WindowDataset {
	// Removed reports were invalid, so they don't count toward any figure.
	const docs = allDocs.filter((d) => d.status !== 'removed');
	const days = WINDOW_DAYS[window];
	const since = now - days * DAY_MS;
	const inWindow = docs.filter((d) => d.createdAt.getTime() >= since);
	const prior = docs.filter((d) => {
		const t = d.createdAt.getTime();
		return t >= since - days * DAY_MS && t < since;
	}).length;

	const total = inWindow.length;
	const reportsDelta =
		prior === 0
			? total === 0
				? `No reports in prior ${window}`
				: `None in prior ${window}`
			: `${total >= prior ? '+' : ''}${Math.round(((total - prior) / prior) * 100)}% vs prior ${window}`;

	const verifyHours = median(
		inWindow
			.filter((d) => d.verifiedAtTs)
			.map((d) => (d.verifiedAtTs!.getTime() - d.createdAt.getTime()) / 3_600_000)
	);

	// Resolve time per issue group: its first report to the lead's resolution, for groups
	// resolved inside the window.
	const groupsById = Object.fromEntries(queue.items.map((g) => [g.id, g]));
	const firstMsByGroup: Record<string, number> = {};
	for (const d of docs) {
		const id = groupId(d);
		const t = d.createdAt.getTime();
		firstMsByGroup[id] = Math.min(firstMsByGroup[id] ?? t, t);
	}
	const resolveDays = median(
		docs
			.filter((d) => !d.mergedInto && d.status === 'resolved')
			.flatMap((lead) => {
				const at = resolvedAt(lead);
				if (!at || at.getTime() < since) return [];
				const first = firstMsByGroup[lead.id] ?? lead.createdAt.getTime();
				return [Math.max(0, (at.getTime() - first) / DAY_MS)];
			})
	);

	const categories = (Object.keys(categoryLabels) as CategoryCode[])
		.map((code) => {
			const rows = inWindow.filter((d) => d.category === code);
			const groupIds = new Set(rows.map(groupId));
			const scores = [...groupIds].flatMap((id) => {
				const g = groupsById[id];
				return g ? [g.score] : [];
			});
			return {
				category: categoryLabels[code],
				reports: rows.length,
				groups: groupIds.size,
				avgScore: average(scores),
				verifiedRate: pct(rows.filter(isVerified).length, rows.length)
			};
		})
		.sort((a, b) => b.reports - a.reports);

	const threshold = settings.current.criticalThreshold;
	const byBarangay: Record<string, ReportDoc[]> = {};
	for (const d of inWindow) {
		const key = d.area?.trim() || 'Unspecified';
		(byBarangay[key] ??= []).push(d);
	}
	const barangays = Object.entries(byBarangay)
		.map(([barangay, rows]) => {
			const openGroups = [...new Set(rows.map(groupId))].flatMap((id) => {
				const g = groupsById[id];
				return g && g.status !== 'Resolved' ? [g] : [];
			});
			return {
				barangay,
				reports: rows.length,
				criticalGroups: openGroups.filter((g) => g.score >= threshold).length,
				avgAgeDays: average(openGroups.map((g) => g.ageDays))
			};
		})
		.sort((a, b) => b.reports - a.reports || a.barangay.localeCompare(b.barangay));

	// Trend buckets, oldest first, the last one ending tonight.
	const bucketDays = BUCKET_DAYS[window];
	const nowDate = new Date(now);
	const end =
		new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime() + DAY_MS;
	const bucketCount = Math.ceil(days / bucketDays);
	const trend: DailyVolumePoint[] = Array.from({ length: bucketCount }, (_, i) => {
		const start = end - (bucketCount - i) * bucketDays * DAY_MS;
		const stop = start + bucketDays * DAY_MS;
		const rows = docs.filter((d) => {
			const t = d.createdAt.getTime();
			return t >= start && t < stop;
		});
		const startDate = new Date(start);
		return {
			label: bucketDays === 1 ? weekdays[startDate.getDay()] : formatDay(startDate),
			received: rows.length,
			verified: rows.filter(isVerified).length
		};
	});

	return {
		totalReports: total,
		reportsDelta,
		mergeRatePct: pct(inWindow.filter((d) => d.mergedInto).length, total),
		medianVerifyHours: verifyHours === null ? '—' : `${verifyHours.toFixed(1)} h`,
		medianResolveDays: resolveDays === null ? '—' : `${resolveDays.toFixed(1)} d`,
		categories,
		barangays,
		trend
	};
}

/** Analytics computed live from the Firestore reports listener in reports.svelte.ts. */
class AnalyticsState {
	window = $state<TimeWindow>('30d');
	selectedCategory = $state<string>('ALL');

	loaded = $derived(reports.loaded);
	error = $derived(reports.error);

	data = $derived(compute(this.window, reports.docs, Date.now()));

	visibleCategories = $derived(
		this.selectedCategory === 'ALL'
			? this.data.categories
			: this.data.categories.filter((c) => c.category === this.selectedCategory)
	);

	maxCategoryReports = $derived(
		Math.max(1, ...this.data.categories.map((c) => c.reports))
	);

	maxTrendReceived = $derived(
		Math.max(1, ...this.data.trend.map((t) => t.received))
	);

	exportCsv() {
		const headers = [
			'Category',
			'Reports',
			'Issue Groups',
			'Avg Priority Score',
			'Verification Rate (%)'
		];
		const rows = this.visibleCategories.map((c) => [
			csvCell(c.category),
			c.reports,
			c.groups,
			c.avgScore,
			c.verifiedRate
		]);
		const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
		const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `ayos-analytics-${this.window}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}
}

export const analytics = new AnalyticsState();
