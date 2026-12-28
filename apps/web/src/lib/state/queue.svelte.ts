import { ApiError } from '#lib/api.ts';
import {
	categoryLabels,
	DAY_MS,
	formatDay,
	formatDayTime,
	manualCheckReason,
	reports,
	statusLabels,
	type LatLng,
	type ReportDoc,
	type StatusCode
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
	/** The "Update to residents" box: what staff are writing, or else what residents see now. */
	residentUpdate: string;
	/** Set while that box has text that hasn't been sent. */
	unsentUpdate: {
		/** What residents see now, or empty. */
		current: string;
		/** That has changed since staff started writing, say because a colleague sent an update. */
		outdated: boolean;
	} | null;
	reportItems: GroupReportItem[];
}

/** An "Update to residents" that hasn't been sent. */
interface Draft {
	text: string;
	/** What residents saw when staff started writing. */
	over: string;
}

/** A change that's being saved, by the last part of its API route. */
export interface Saving {
	action:
		| 'status'
		| 'severity'
		| 'note'
		| 'remove'
		| 'restore'
		| 'keep-open'
		| 'photos-checked'
		| 'unmerge'
		| 'duplicate-decision';
	/** The report being unmerged. */
	reportId?: string;
	/** The other group that's changing: the one a report may be a duplicate of. */
	groupId?: string;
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

function buildGroup(lead: ReportDoc, draft: Draft | undefined, now: number): IssueGroup {
	const children = reports.childrenOf(lead.id);
	const currentUpdate = lead.statusNote ?? '';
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
		residentUpdate: draft?.text ?? currentUpdate,
		unsentUpdate:
			draft && draft.text.trim() !== currentUpdate.trim()
				? { current: currentUpdate, outdated: draft.over !== currentUpdate }
				: null,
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

export const everyReporter = (count: number) =>
	count === 1 ? 'the reporter' : `all ${count} reporters`;

const statusCodes = Object.fromEntries(
	Object.entries(statusLabels).map(([code, label]) => [label, code])
) as Record<IssueStatus, StatusCode>;

/**
 * What to tell staff when a change didn't work; `what` completes "Couldn’t …". `next` is what they
 * can do when it isn't known whether it worked.
 */
export function failureText(
	what: string,
	error: unknown,
	next = 'Check what this page shows once it has refreshed before you try again.'
) {
	const status = error instanceof ApiError ? error.status : null;
	if (status === 401) return `Couldn’t ${what}: your session had ended.`;
	if (status !== null && status >= 400 && status < 500)
		return `Couldn’t ${what}: ${(error as ApiError).message}`;
	// The API may have saved it before the connection, or the API itself, failed.
	const why = status === 0 ? 'the server didn’t answer' : 'something went wrong on the server';
	return `Tried to ${what}, but ${why}, so it may or may not have been saved. ${next}`;
}

class QueueState {
	selectedCategory = $state<string>('ALL');
	selectedBarangay = $state<string>('ALL');
	selectedStatus = $state<StatusFilter>('OPEN');
	selectedIssueId = $state<string | null>(null);
	/** How the last change went, with a line for each if several were being saved at once. */
	feedback = $state<string | null>(null);
	/** What's being saved, by group id. A group takes one change at a time; see reports.change(). */
	saving = $state<Record<string, Saving | undefined>>({});
	/** The issue whose "Remove report" confirmation is open, if any. */
	removingIssueId = $state<string | null>(null);
	/** Unsent "Update to residents" text, by group id. */
	drafts = $state<Record<string, Draft>>({});
	/** Reasons typed for removals that aren't saved yet, by group id. */
	reasons = $state<Record<string, string>>({});

	/** Every issue group: reports that aren't merged into another one. */
	items = $derived.by(() => {
		const now = reports.now;
		return reports.docs
			.filter((d) => !d.mergedInto)
			.map((d) => buildGroup(d, this.drafts[d.id], now));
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
		this.clearFeedback();
		this.selectedIssueId = id;
	}

	/** Leaves the feedback: what they changed last may have failed as they left. */
	closeIssue() {
		this.removingIssueId = null;
		this.selectedIssueId = null;
	}

	/** Clears what earlier changes said, unless others are still being saved: then it's added to. */
	clearFeedback() {
		if (Object.keys(this.saving).length === 0) this.feedback = null;
	}

	/** Says something that isn't about a change, or why there wasn't one. */
	tell(text: string) {
		this.clearFeedback();
		this.say(text);
	}

	/** Adds how a change went to what's said about others. */
	say(text: string) {
		this.feedback = this.feedback ? `${this.feedback}\n${text}` : text;
	}

	/**
	 * Saves a change to every report in the group, and returns whether it's certain that it worked. If
	 * not, it says so; `what` completes "Couldn’t …" there. Ignored while the group, or the other one
	 * that changes, has another change being saved, such as the first of two clicks.
	 */
	async #save(issueId: string, saving: Saving, what: string, body?: unknown) {
		const groups = saving.groupId ? [issueId, saving.groupId] : [issueId];
		if (groups.some((id) => this.saving[id])) return false;
		this.clearFeedback();
		for (const id of groups) this.saving[id] = saving;
		try {
			await reports.change(issueId, saving.action, body);
			return true;
		} catch (error) {
			console.warn(`[queue] Couldn’t ${what}:`, error);
			this.say(failureText(what, error));
			return false;
		} finally {
			for (const id of groups) delete this.saving[id];
		}
	}

	/**
	 * Goes with a change that would undo a removal or take the place of the reason for it, so the API
	 * can refuse it if a colleague removed or restored the issue before this page showed that.
	 */
	#showsRemoved(issueId: string) {
		return reports.byId(issueId)?.status === 'removed';
	}

	/** Sets the status on the group and every merged report, so each resident sees it. */
	async setStatus(issueId: string, label: IssueStatus) {
		if (label === 'Removed') {
			this.removingIssueId = issueId;
			return;
		}
		const what = `update the status of ${issueId}`;
		const body = { status: statusCodes[label], removed: this.#showsRemoved(issueId) };
		if (await this.#save(issueId, { action: 'status' }, what, body))
			// It may have been removed after they opened the menu, which stays open when a list comes in.
			this.say(
				body.removed
					? `Restored ${issueId} and set its status to ${label}.`
					: `Status set to ${label} on ${issueId}.`
			);
	}

	async setSeverity(issueId: string, option: string) {
		const severity = Number.parseInt(option, 10);
		if (!Number.isInteger(severity)) return;
		// The new score says that it worked.
		await this.#save(issueId, { action: 'severity' }, `save the severity of ${issueId}`, {
			severity
		});
	}

	setDraft(issueId: string, text: string) {
		const current = reports.byId(issueId)?.statusNote ?? '';
		if (text === current) this.discardDraft(issueId);
		else this.drafts[issueId] = { text, over: this.drafts[issueId]?.over ?? current };
	}

	/** Goes back to what residents see now. */
	discardDraft(issueId: string) {
		delete this.drafts[issueId];
	}

	/**
	 * An update can have been sent without an answer that says so. Once the list has it, it isn't a
	 * draft any more: it would hide the next one that a colleague sends. Neither is a stray space after
	 * an update that has changed since. Until then it stays, as they may be about to write more.
	 */
	discardSentDrafts() {
		for (const { id, statusNote } of reports.docs) {
			const draft = this.drafts[id];
			if (!draft) continue;
			const outdated = draft.over !== (statusNote ?? '');
			if (draft.text === statusNote || (outdated && draft.text.trim() === draft.over))
				this.discardDraft(id);
		}
	}

	/** Splits a merged report back out into its own group. */
	async unmergeReport(issueId: string, reportCode: string) {
		const saving: Saving = { action: 'unmerge', reportId: reportCode };
		const what = `unmerge ${reportCode} from ${issueId}`;
		if (await this.#save(issueId, saving, what, { reportId: reportCode }))
			this.say(`Unmerged ${reportCode} from ${issueId}.`);
	}

	/**
	 * Saves what staff decided about a report that may be a duplicate of the group. `combinedScore` is
	 * the one they were shown. Returns whether it's certain that it was saved.
	 */
	async decideDuplicate(
		reportId: string,
		groupId: string,
		decision: 'confirmed' | 'rejected' | 'recurrence',
		combinedScore: number
	) {
		const [what, done] = {
			confirmed: [`merge ${reportId} into ${groupId}`, `Merged ${reportId} into ${groupId}.`],
			rejected: [
				`mark ${reportId} as not a duplicate of ${groupId}`,
				`Marked ${reportId} as not a duplicate of ${groupId}.`
			],
			recurrence: [
				`flag ${reportId} as a recurrence of ${groupId}`,
				`Flagged ${reportId} as a recurrence of ${groupId}.`
			]
		}[decision];
		const saving: Saving = { action: 'duplicate-decision', groupId };
		const body = { groupId, decision, combinedScore };
		if (!(await this.#save(reportId, saving, what, body))) return false;
		this.say(done);
		return true;
	}

	/**
	 * Removes an invalid issue group (FR-20): every report in it becomes 'removed', which takes it
	 * off the mobile map, list and similar-issue check, and out of the queue and duplicate review.
	 * The reason is posted as the status note, so reporters are told why. Restorable.
	 * Returns whether it was removed.
	 */
	async removeIssue(issueId: string, reason: string) {
		const note = reason.trim();
		if (!note) {
			this.tell('Give a reason for removing it; reporters will see it.');
			return false;
		}
		if (!(await this.#save(issueId, { action: 'remove' }, `remove ${issueId}`, { reason: note })))
			return false;
		delete this.reasons[issueId];
		if (this.removingIssueId === issueId) this.removingIssueId = null;
		// The API leaves a report alone that a colleague has removed already.
		const shown = reports.byId(issueId)?.statusNote ?? note;
		if (shown !== note) {
			this.say(
				`${issueId} had already been removed, so your reason wasn’t used. Reporters see: “${shown}”`
			);
			return true;
		}
		// Not one that a colleague unmerged meanwhile, which stays in the group until the next list.
		const merged = reports.childrenOf(issueId).filter((d) => d.status === 'removed').length;
		const withMerged = merged
			? ` and its ${merged} merged ${merged === 1 ? 'report' : 'reports'}`
			: '';
		this.say(
			`Removed ${issueId}${withMerged}. It’s off the queue now; you can restore it from All reports.`
		);
		return true;
	}

	/** Undoes removeIssue: puts back each report's status and note from before. */
	async restoreIssue(issueId: string) {
		if (await this.#save(issueId, { action: 'restore' }, `restore ${issueId}`))
			this.say(`Restored ${issueId}.`);
	}

	/**
	 * Clears the "Looks fixed" flag without resolving: staff checked and it's still broken. New
	 * "Looks fixed" answers after this flag it again, also ones that aren't on the page yet.
	 */
	async dismissLooksFixed(issueId: string) {
		const seen = reports.byId(issueId)?.confirmFixed;
		if (seen === undefined) return;
		if (!(await this.#save(issueId, { action: 'keep-open' }, `keep ${issueId} open`, { seen })))
			return;
		// A colleague may have closed it before this page showed that. The API leaves the status alone.
		const status = this.items.find((i) => i.id === issueId)?.status;
		this.say(
			status === 'Resolved' || status === 'Removed'
				? `${issueId} had already been ${status.toLowerCase()}, so it isn’t open. Change its status to open it again.`
				: `Kept ${issueId} open; the “Looks fixed” answers are marked as reviewed.`
		);
	}

	/** Clears "Needs manual check": staff looked at the group's flagged photos themselves. */
	async markPhotosChecked(issueId: string) {
		const what = `mark the photos on ${issueId} as checked`;
		if (await this.#save(issueId, { action: 'photos-checked' }, what))
			this.say(`Marked the photos on ${issueId} as checked.`);
	}

	/** Posts the update as the status note on every report in the group, or a new removal reason. */
	async sendUpdate(issueId: string) {
		const issue = this.items.find((i) => i.id === issueId);
		if (!issue) return;
		const note = issue.residentUpdate.trim();
		if (!note) {
			this.tell('Write an update before sending it.');
			return;
		}
		// Nobody would be told. A merged report can have another one, though.
		const group = [reports.byId(issueId), ...reports.childrenOf(issueId)];
		if (group.every((d) => d?.statusNote === note)) {
			this.tell(`This update on ${issueId} was already sent, so it wasn’t sent again.`);
			return;
		}
		// Exactly what residents will see, so it can be told apart from what's written after it.
		this.setDraft(issueId, note);
		const what = `send the update on ${issueId}`;
		const body = { note, removed: this.#showsRemoved(issueId) };
		if (!(await this.#save(issueId, { action: 'note' }, what, body))) return;
		// They may have gone on writing meanwhile. That's the start of another update.
		const draft = this.drafts[issueId];
		if (draft?.text === note) this.discardDraft(issueId);
		else if (draft) draft.over = note;
		this.say(`Update sent to ${everyReporter(issue.reports)} on ${issue.groupCode}.`);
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
reports.onList = () => queue.discardSentDrafts();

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
