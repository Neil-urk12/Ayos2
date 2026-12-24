import {
	categoryLabels,
	DAY_MS,
	formatDay,
	formatDayTime,
	manualCheckReason,
	NOT_SAVED,
	reports,
	statusLabels,
	type LatLng,
	type ReportDoc
} from './reports.svelte.ts';
import { csvCell, downloadCsv } from './report-list.svelte.ts';
import { settings, type Settings } from './settings.svelte.ts';

export type IssueStatus = 'In progress' | 'Verified' | 'Received' | 'Resolved' | 'Removed';

export interface GroupReportItem {
	id: string;
	code: string;
	submitted: string;
	matchScore: string;
	mergedBy: string;
	canUnmerge: boolean;
}

export interface IssueGroup {
	/** The group's lead report id (reports/{id}); merged reports point at it via mergedInto. */
	id: string;
	groupCode: string;
	/** The resident's description of the problem; falls back to the generated title. */
	title: string;
	category: string;
	street: string;
	barangay: string;
	/** Where the group's lead report is. */
	location: LatLng;
	firstReportedLabel: string;
	reports: number;
	ageDays: number;
	score: number;
	status: IssueStatus;
	photoCount: number;
	severityScore: number; // 1–5
	severitySelect: string;
	safetyImpact: string;
	/** Residents' "Is it still there?" answers on the group (FR-11). */
	confirmStillThere: number;
	confirmFixed: number;
	/** "Looks fixed" answers staff haven't reviewed yet; > 0 flags the issue for a check. */
	unreviewedFixed: number;
	/** Reports in the group whose photo check failed or timed out, with the reason. */
	manualChecks: { id: string; reason: string }[];
	residentUpdate: string;
	reportItems: GroupReportItem[];
}

/** The staff severity dropdown's options, by severity. */
const severityOptions: Record<number, string> = {
	4: '4 · Major: affects traffic',
	3: '3 · Moderate: night visibility',
	2: '2 · Minor: pedestrian detour',
	1: '1 · Low: intermittent'
};

/** Used until staff set a severity on the issue page. */
const DEFAULT_SEVERITY = 2;

/** Bar fill (0–1) for each safety impact level; also its contribution to the score. */
const safetyFill: Record<string, number> = { High: 0.9, Medium: 0.6, Low: 0.35 };

/**
 * Priority score, 0–100, with the weights admins set (or `w`, for the weights page
 * preview). Same bars as the breakdown on the issue page.
 */
export function priorityScore(
	severity: number,
	safetyImpact: string,
	ageDays: number,
	count: number,
	w: Settings['weights'] = settings.current.weights
) {
	return Math.round(
		100 *
			(w.severity * (severity / 5) +
				w.safety * safetyFill[safetyImpact] +
				w.age * Math.min(1, ageDays * 0.07) +
				w.reports * Math.min(1, count * 0.15))
	);
}

function buildGroup(lead: ReportDoc, drafts: Record<string, string>, now: number): IssueGroup {
	const children = reports.childrenOf(lead.id);
	const members = [lead, ...children];
	const firstMs = Math.min(...members.map((m) => m.createdAt.getTime()));
	const ageDays = Math.max(0, Math.floor((now - firstMs) / DAY_MS));
	const severity = lead.severity ?? DEFAULT_SEVERITY;
	const safetyImpact = members.some((m) => m.danger) ? 'High' : 'Medium';
	// reportCount on the lead already includes merged reports (added on merge).
	const count = lead.reportCount;
	// Residents of a merged report can reopen it themselves, which leaves the lead as it is, so a
	// resolved group with an unresolved member is open again.
	const reopened = lead.status === 'resolved' && children.some((c) => c.status !== 'resolved');
	const ageLabel = ageDays === 0 ? 'today' : `${ageDays} ${ageDays === 1 ? 'day' : 'days'} ago`;

	return {
		id: lead.id,
		groupCode: lead.id,
		title: lead.description.trim() || lead.title,
		category: categoryLabels[lead.category] ?? lead.category,
		street: lead.street,
		barangay: lead.area,
		location: { latitude: lead.latitude, longitude: lead.longitude },
		firstReportedLabel: `first reported ${formatDay(new Date(firstMs))} (${ageLabel})`,
		reports: count,
		ageDays,
		score: priorityScore(severity, safetyImpact, ageDays, count),
		status: (reopened ? 'In progress' : statusLabels[lead.status]) as IssueStatus,
		photoCount: members.length,
		severityScore: severity,
		severitySelect: severityOptions[severity] ?? severityOptions[DEFAULT_SEVERITY],
		safetyImpact,
		confirmStillThere: lead.confirmStillThere,
		confirmFixed: lead.confirmFixed,
		// Only open issues need a check; a resolved or removed one is already closed.
		unreviewedFixed:
			lead.status === 'resolved' || lead.status === 'removed'
				? 0
				: Math.max(0, lead.confirmFixed - lead.fixReviewedCount),
		manualChecks: members.flatMap((m) => {
			const reason = manualCheckReason(m, now);
			return reason ? [{ id: m.id, reason }] : [];
		}),
		residentUpdate: drafts[lead.id] ?? lead.statusNote ?? '',
		reportItems: [
			{
				id: lead.id,
				code: lead.id,
				submitted: formatDayTime(lead.createdAt),
				matchScore: 'First report',
				mergedBy: '—',
				canUnmerge: false
			},
			...children.map((child) => ({
				id: child.id,
				code: child.id,
				submitted: formatDayTime(child.createdAt),
				matchScore: child.mergeScore?.toFixed(2) ?? '—',
				mergedBy: child.mergedByName ?? '—',
				canUnmerge: true
			}))
		]
	};
}

/** Queue status filter: 'OPEN' (the default) is every group still being worked on. */
export type StatusFilter = 'OPEN' | 'ALL' | IssueStatus;

export const statusFilterOptions: { value: StatusFilter; label: string }[] = [
	{ value: 'OPEN', label: 'All open' },
	{ value: 'Received', label: 'Received' },
	{ value: 'Verified', label: 'Verified' },
	{ value: 'In progress', label: 'In progress' },
	{ value: 'Resolved', label: 'Resolved' },
	{ value: 'Removed', label: 'Removed' },
	{ value: 'ALL', label: 'All statuses' }
];

class QueueState {
	selectedCategory = $state<string>('ALL');
	selectedBarangay = $state<string>('ALL');
	selectedStatus = $state<StatusFilter>('OPEN');
	selectedIssueId = $state<string | null>(null);
	feedback = $state<string | null>(null);
	/** The issue whose "Remove report" confirmation is open, if any. */
	removingIssueId = $state<string | null>(null);
	/** Unsent "Update to residents" text, by group id. */
	drafts = $state<Record<string, string>>({});

	/** Every issue group: reports that aren't merged into another one. */
	items = $derived.by(() => {
		const now = reports.now;
		return reports.docs.filter((d) => !d.mergedInto).map((d) => buildGroup(d, this.drafts, now));
	});

	categories = $derived(Array.from(new Set(this.items.map((i) => i.category))).sort());
	barangays = $derived(Array.from(new Set(this.items.map((i) => i.barangay))).sort());

	/** Groups matching the filters (by default the open ones), highest score first. */
	filteredItems = $derived(
		this.items
			.filter((item) => {
				const status = this.selectedStatus;
				const matchStatus =
					status === 'ALL' ||
					(status === 'OPEN'
						? item.status !== 'Resolved' && item.status !== 'Removed'
						: item.status === status);
				const matchCat = this.selectedCategory === 'ALL' || item.category === this.selectedCategory;
				const matchBrgy =
					this.selectedBarangay === 'ALL' || item.barangay === this.selectedBarangay;
				return matchStatus && matchCat && matchBrgy;
			})
			.sort((a, b) => b.score - a.score)
	);

	selectedIssue = $derived(
		this.selectedIssueId === null
			? null
			: (this.items.find((item) => item.id === this.selectedIssueId) ?? null)
	);

	criticalCount = $derived(
		this.filteredItems.filter((i) => i.score >= settings.current.criticalThreshold).length
	);

	/** Reports behind the listed groups. */
	reportTotal = $derived(this.filteredItems.reduce((sum, i) => sum + i.reports, 0));

	/** Median hours from submission to verification over the last 30 days, or null. */
	medianVerifyHours = $derived.by(() => {
		const since = Date.now() - 30 * DAY_MS;
		const hours = reports.docs
			.filter((d) => d.verifiedAt && d.verifiedAt.getTime() >= since)
			.map((d) => (d.verifiedAt!.getTime() - d.createdAt.getTime()) / 3_600_000)
			.sort((a, b) => a - b);
		if (hours.length === 0) return null;
		const mid = Math.floor(hours.length / 2);
		return hours.length % 2 ? hours[mid] : (hours[mid - 1] + hours[mid]) / 2;
	});

	openIssue(id: string) {
		this.feedback = null;
		this.selectedIssueId = id;
	}

	closeIssue() {
		this.feedback = null;
		this.removingIssueId = null;
		this.selectedIssueId = null;
	}

	/*
	 * Changing reports. None of these reach the API yet, so each says that nothing was saved. The
	 * API has a route for each, at /api/staff/reports/{lead's id}/…, which applies the change to
	 * every report in the group, checks what else staff did meanwhile, and answers with the reports
	 * it changed. To connect one, call it with staff.request, show the error's message if it fails,
	 * and put the answer into reports.docs; see poll() for the load that may be under way then.
	 */

	/** To: status, { status }. */
	async setStatus(issueId: string, label: IssueStatus) {
		if (label === 'Removed') {
			this.removingIssueId = issueId;
			return;
		}
		this.feedback = NOT_SAVED;
	}

	/** To: severity, { severity }. */
	async setSeverity(issueId: string, option: string) {
		const severity = Number.parseInt(option, 10);
		if (!Number.isInteger(severity)) return;
		this.feedback = NOT_SAVED;
	}

	setDraft(issueId: string, text: string) {
		this.drafts[issueId] = text;
	}

	/** Splits a merged report back out into its own group. To: unmerge, { reportId }. */
	async unmergeReport(issueId: string, reportCode: string) {
		this.feedback = `${reportCode} is still merged into ${issueId}. ${NOT_SAVED}`;
	}

	/**
	 * Removes an invalid issue group (FR-20): every report in it becomes 'removed', which takes it
	 * off the mobile map, list and similar-issue check, and out of the queue and duplicate review.
	 * The reason is posted as the status note, so reporters are told why. Restorable.
	 * To: remove, { reason }. Returns whether it was removed.
	 */
	async removeIssue(issueId: string, reason: string) {
		if (!reason.trim()) {
			this.feedback = 'Give a reason for removing it; reporters will see it.';
			return false;
		}
		this.feedback = `${issueId} wasn’t removed. ${NOT_SAVED}`;
		return false;
	}

	/** Undoes removeIssue: puts back each report's status and note from before. To: restore. */
	async restoreIssue(issueId: string) {
		this.feedback = `${issueId} wasn’t restored. ${NOT_SAVED}`;
	}

	/**
	 * Clears the "Looks fixed" flag without resolving: staff checked and it's still broken. New
	 * "Looks fixed" answers after this flag it again. To: keep-open, { seen: confirmFixed as shown }.
	 */
	async dismissLooksFixed(issueId: string) {
		this.feedback = `The answers on ${issueId} aren’t marked as reviewed. ${NOT_SAVED}`;
	}

	/**
	 * Clears "Needs manual check": staff looked at the group's flagged photos themselves.
	 * To: photos-checked.
	 */
	async markPhotosChecked(issueId: string) {
		this.feedback = `The photos on ${issueId} aren’t marked as checked. ${NOT_SAVED}`;
	}

	/** Posts the update as the status note on every report in the group. To: note, { note }. */
	async sendUpdate(issueId: string) {
		const issue = this.items.find((i) => i.id === issueId);
		if (!issue) return;
		if (!issue.residentUpdate.trim()) {
			this.feedback = 'Write an update before sending it.';
			return;
		}
		// The draft stays, so nothing they wrote is lost.
		this.feedback = `Update not sent. ${NOT_SAVED}`;
	}

	exportCsv() {
		const headers = [
			'Rank',
			'Group Code',
			'Issue Group',
			'Category',
			'Street',
			'Barangay',
			'Reports',
			'Age Days',
			'Score',
			'Status'
		];
		const rows = this.filteredItems.map((item, idx) => [
			idx + 1,
			csvCell(item.groupCode),
			csvCell(item.title),
			csvCell(item.category),
			csvCell(item.street),
			csvCell(item.barangay),
			item.reports,
			item.ageDays,
			item.score,
			csvCell(item.status)
		]);
		downloadCsv('priority-queue.csv', headers, rows);
	}
}

export const queue = new QueueState();

export type PriorityTier = 'Critical' | 'High' | 'Medium' | 'Low';

/** Score bands, highest first; the queue's score bars and the map pins share these colors. */
export const priorityTiers: { tier: PriorityTier; color: string }[] = [
	{ tier: 'Critical', color: '#dc2626' },
	{ tier: 'High', color: '#ea580c' },
	{ tier: 'Medium', color: '#d97706' },
	{ tier: 'Low', color: '#475569' }
];

export function scoreTier(score: number): PriorityTier {
	if (score >= settings.current.criticalThreshold) return 'Critical';
	if (score >= 60) return 'High';
	if (score >= 45) return 'Medium';
	return 'Low';
}

export function scoreColor(score: number): string {
	const tier = scoreTier(score);
	return priorityTiers.find((t) => t.tier === tier)!.color;
}
