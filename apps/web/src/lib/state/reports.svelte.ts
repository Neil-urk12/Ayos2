import { ApiError } from '#lib/api.ts';
import { poll, type Polling } from '#lib/poll.ts';
import { staff } from './auth.svelte.ts';

export type CategoryCode = 'road' | 'drainage' | 'streetlight' | 'sidewalk';
/** 'removed': taken down by staff as invalid; hidden from everyone but its reporters. */
export type StatusCode = 'received' | 'verified' | 'in_progress' | 'resolved' | 'removed';

export const categoryLabels: Record<CategoryCode, string> = {
	road: 'Road damage',
	drainage: 'Drainage',
	streetlight: 'Streetlight',
	sidewalk: 'Sidewalk'
};

export const statusLabels: Record<StatusCode, string> = {
	received: 'Received',
	verified: 'Verified',
	in_progress: 'In progress',
	resolved: 'Resolved',
	removed: 'Removed'
};

/**
 * A report as GET /api/staff/reports sends it, less the fields the dashboard doesn't use, and with
 * its times as dates. Residents write the first block; staff and the API the rest.
 */
export interface ReportDoc {
	id: string;
	title: string;
	category: CategoryCode;
	street: string;
	area: string;
	danger: boolean;
	description: string;
	latitude: number;
	longitude: number;
	/** GPS accuracy in metres; 0 when the resident pinned the spot on the map (FR-04). */
	accuracy: number;
	createdAt: Date;

	status: StatusCode;
	statusNote: string | null;
	/** When this report itself was first verified, for the time-to-verify KPI. */
	verifiedAt: Date | null;
	/** When staff marked it resolved, for the time-to-resolve KPI. */
	resolvedAt: Date | null;
	/** 1–5, set by staff on the issue page. */
	severity: number | null;
	/** Everyone behind the report; on a group's lead, that includes the merged reports. */
	reportCount: number;
	/** The group (report id) this report was merged into by duplicate review. */
	mergedInto: string | null;
	mergeScore: number | null;
	mergedByName: string | null;
	/** A fixed group this report was flagged as a recurrence of. */
	recurrenceOf: string | null;
	/** Groups staff said this report is not a duplicate of. Only on reports still in review. */
	notDuplicateOf: string[];
	/** Photo similarity (0–1) to each group it was compared with, by group id. Also only on those. */
	imageScores: Record<string, number>;
	/** "Is it still there?" answers from residents (FR-11), counted on the group's lead. */
	confirmStillThere: number;
	confirmFixed: number;
	/** confirmFixed when staff last reviewed the "Looks fixed" answers; newer ones flag it. */
	fixReviewedCount: number;
	/** How the photo check went; 'checked' once staff looked at it by eye, null without a photo. */
	analysisStatus: 'pending' | 'done' | 'failed' | 'checked' | null;
	analysisError: string | null;
	analysisUpdatedAt: Date | null;
}

type DateField = 'createdAt' | 'verifiedAt' | 'resolvedAt' | 'analysisUpdatedAt';
/** The same in JSON, where times are text like "2026-11-27T01:43:00.000Z". */
export type ReportJson = {
	[Field in keyof ReportDoc]: Field extends DateField
		? string | Extract<ReportDoc[Field], null>
		: ReportDoc[Field];
};

/**
 * A report as the API answers a change with it. Working these fields out takes more queries, so only
 * the list has them.
 */
type ChangedReport = Omit<ReportJson, 'imageScores' | 'notDuplicateOf' | 'mergedByName'>;

const toDate = (value: string | null) => (value === null ? null : new Date(value));

export function toReportDoc(json: ReportJson): ReportDoc {
	return {
		...json,
		createdAt: toDate(json.createdAt)!,
		verifiedAt: toDate(json.verifiedAt),
		resolvedAt: toDate(json.resolvedAt),
		analysisUpdatedAt: toDate(json.analysisUpdatedAt)
	};
}

export type LatLng = { latitude: number; longitude: number };

/** Metres between two reports (haversine), same as the app and the API. */
export function reportDistance(a: LatLng, b: LatLng) {
	const rad = Math.PI / 180;
	const h =
		Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2 +
		Math.cos(a.latitude * rad) *
			Math.cos(b.latitude * rad) *
			Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2;
	return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

export const DAY_MS = 24 * 60 * 60 * 1000;

/** A check still 'pending' after this long timed out. Must match apps/api/src/domain.ts. */
export const ANALYSIS_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Why staff should look at this report's photos themselves, or null. The photo check failed,
 * or timed out; duplicate suggestions for it then rest on distance and time alone.
 */
export function manualCheckReason(d: ReportDoc, now = Date.now()): string | null {
	if (d.analysisStatus === 'failed') return d.analysisError || 'Photo analysis failed';
	if (
		d.analysisStatus === 'pending' &&
		d.analysisUpdatedAt &&
		now - d.analysisUpdatedAt.getTime() > ANALYSIS_TIMEOUT_MS
	) {
		return 'Photo analysis timed out';
	}
	return null;
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Nov 15", matching the mobile app. */
export function formatDay(date: Date) {
	return `${months[date.getMonth()]} ${date.getDate()}`;
}

/** "Nov 15, 9:43 AM", matching the mobile app. */
export function formatDayTime(date: Date) {
	const hours = date.getHours();
	const minutes = String(date.getMinutes()).padStart(2, '0');
	return `${formatDay(date)}, ${hours % 12 || 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** Whether staff still have to deal with it. */
const isOpen = (d: ReportDoc) => d.status !== 'resolved' && d.status !== 'removed';

/**
 * What staff are told instead of a change being saved, while the actions that review duplicates and
 * save settings still have to be connected to the API.
 */
export const NOT_SAVED =
	'Not saved. This part of the dashboard still has to be moved to the new server.';

/** Copy of every report, kept up to date and shared by the queue and duplicate review. */
class ReportsState {
	/** Replaced as a whole, and only when something changed. */
	docs = $state.raw<ReportDoc[]>([]);
	loaded = $state(false);
	/** Set while the last refresh failed; `docs` are then what was loaded before that. */
	error = $state<string | null>(null);
	/** Ticks every minute, so time-based flags (a timed-out photo check) update on their own. */
	now = $state(Date.now());
	/** Called when a list with changes has come in. Set by the queue. */
	onList = () => {};

	#polling: Polling | null = null;
	/** The list as it was last loaded, or empty once `docs` have changed since. */
	#lastText = '';
	/** How many lists have come in. */
	#loads = 0;

	/** Starts polling; returns a function that stops. Call once signed in as staff. */
	start() {
		const tick = setInterval(() => (this.now = Date.now()), 60_000);
		let loadedAt = '';
		const polling = poll(
			// shortcut: loads every report ever filed; see the same note on the API's route.
			(signal) => staff.request<{ reports: ReportJson[] }>('/api/staff/reports', { signal }),
			(data) => {
				this.#loads += 1;
				loadedAt = formatDayTime(new Date());
				this.error = null;
				// Most of the time nothing changed. Then leave the pages alone.
				const text = JSON.stringify(data.reports);
				if (this.loaded && text === this.#lastText) return;
				this.#lastText = text;
				this.docs = data.reports.map(toReportDoc);
				this.loaded = true;
				this.onList();
			},
			(error) => {
				console.warn('[reports] Could not load reports:', error);
				const why = error instanceof ApiError ? ` ${error.message}` : '';
				this.error = this.loaded
					? `Couldn’t refresh the reports, so these are from ${loadedAt}.${why}`
					: `Couldn’t load reports.${why}`;
			}
		);
		this.#polling = polling;
		return () => {
			clearInterval(tick);
			polling.stop();
			this.#polling = null;
		};
	}

	/**
	 * Saves a change to an issue group: `action` is the last part of an API route under
	 * /api/staff/reports/{lead's id}/. The API answers with the reports it changed, which are shown at
	 * once. Throws if it didn't work, or may not have, and then loads the list again.
	 *
	 * Make one change to a group at a time: each answer has the whole group as it was then, so an
	 * earlier one that comes in last would undo the later one here.
	 */
	async change(leadId: string, action: string, body?: unknown) {
		const loads = this.#loads;
		try {
			const { reports: changed } = await staff.request<{ reports: ChangedReport[] }>(
				`/api/staff/reports/${encodeURIComponent(leadId)}/${action}`,
				{ method: 'POST', body }
			);
			const polling = this.#polling;
			// They signed out meanwhile.
			if (!polling) return;
			const complete = this.#show(leadId, changed);
			// A list that's on its way may be from before the change, and one that came in during it from
			// after the answer, with what a colleague did next.
			if (!complete || polling.loading() || loads !== this.#loads) polling.refresh();
		} catch (error) {
			if (staff.signedIn) this.#polling?.refresh();
			throw error;
		}
	}

	/** Puts changed reports into the list. Returns whether that's all there is to update in it. */
	#show(leadId: string, changed: ChangedReport[]) {
		// The answer lacks a report that a colleague unmerged before this page showed that.
		let complete = this.childrenOf(leadId).every((d) => changed.some(({ id }) => id === d.id));
		const after = changed.map((json) => {
			const before = this.byId(json.id);
			const { imageScores, mergedByName } = before ?? { imageScores: {}, mergedByName: null };
			let notDuplicateOf = before?.notDuplicateOf ?? [];
			// Unmerging says that it's not a duplicate. Duplicate review would suggest the same again.
			if (before?.mergedInto && !json.mergedInto)
				notDuplicateOf = [...notDuplicateOf, before.mergedInto];
			const doc = toReportDoc({ imageScores, notDuplicateOf, mergedByName, ...json });
			// Those three fields change when a report is merged or unmerged, or is back in review.
			if (before?.mergedInto !== doc.mergedInto || (isOpen(doc) && !isOpen(before)))
				complete = false;
			return doc;
		});
		this.docs = [
			...after.filter((d) => !this.byId(d.id)),
			...this.docs.map((d) => after.find(({ id }) => id === d.id) ?? d)
		];
		// Or the next list would be skipped if it's the same as the last one, say because a colleague
		// has put back what was changed here.
		this.#lastText = '';
		return complete;
	}

	stop() {
		this.docs = [];
		this.loaded = false;
		this.error = null;
	}

	byId(id: string) {
		return this.docs.find((d) => d.id === id);
	}

	/** Merged reports by group id, oldest first. Built once per change, not once per group. */
	#children = $derived.by(() => {
		// Rebuilt by the $derived on every change and never mutated after, so it needn't be reactive.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const byGroup = new Map<string, ReportDoc[]>();
		for (const d of this.docs) {
			if (!d.mergedInto) continue;
			const list = byGroup.get(d.mergedInto);
			if (list) list.push(d);
			else byGroup.set(d.mergedInto, [d]);
		}
		for (const list of byGroup.values())
			list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
		return byGroup;
	});

	/** Reports merged into `groupId`, oldest first. Don't mutate the result: it's shared. */
	childrenOf(groupId: string): readonly ReportDoc[] {
		return this.#children.get(groupId) ?? [];
	}
}

export const reports = new ReportsState();
