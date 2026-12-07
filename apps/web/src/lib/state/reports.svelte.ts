import { collection, doc, onSnapshot, type DocumentData, type Timestamp } from 'firebase/firestore';

import { db } from '#lib/firebase.ts';

export type CategoryCode = 'road' | 'drainage' | 'streetlight' | 'sidewalk';
/** 'removed': taken down by staff as invalid; the mobile app hides it from public views. */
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
 * A reports/{id} document. Residents write the first block from the mobile app
 * (apps/mobile/src/data/reports-store.tsx); staff write the rest from this dashboard.
 */
export interface ReportDoc {
	id: string;
	reporterId: string;
	title: string;
	category: CategoryCode;
	street: string;
	area: string;
	reportCount: number;
	status: StatusCode;
	reportedOn: string;
	receivedAt: string;
	danger: boolean;
	description: string;
	map: { x: number; y: number };
	/** GPS position from the mobile app (FR-04); missing on reports from before GPS. */
	location?: { latitude: number; longitude: number };
	accuracy?: number;
	/** 240 px JPEG data URI of the reporter's first photo, set by the mobile app. */
	thumbnail?: string;
	createdAt: Date;

	// Staff fields. The *On/*At strings are what the mobile app shows as-is.
	statusNote?: string;
	assignedTo?: string;
	verifiedAt?: string;
	/** When the report was first verified, for the time-to-verify KPI. */
	verifiedAtTs?: Date;
	resolvedOn?: string;
	/** When staff marked it resolved, for the time-to-resolve KPI. */
	resolvedAtTs?: Date;
	awaitingConfirmation?: boolean;
	/** Status and note from before staff removed it; put back on restore. */
	preRemoval?: { status: StatusCode; statusNote: string | null };
	removedBy?: string;
	/** 1–5, set by staff on the issue page. */
	severity?: number;
	/** The group (report id) this report was merged into by duplicate review. */
	mergedInto?: string;
	mergeScore?: string;
	mergedBy?: string;
	/** The report's own fields before the merge copied the group's over them; restored on unmerge. */
	preMerge?: {
		status: StatusCode;
		statusNote: string | null;
		verifiedAt: string | null;
		assignedTo: string | null;
	};
	/** Groups staff said this report is not a duplicate of. */
	notDuplicateOf?: string[];
	/** A fixed group this report was flagged as a recurrence of. */
	recurrenceOf?: string;
	/** Photo similarity (0–1) to each nearby group, keyed by group id, from on_report_created. */
	imageScores?: Record<string, number>;
	/** "Is it still there?" answers from residents (FR-11), counted on the group's lead. */
	confirmStillThere?: number;
	confirmFixed?: number;
	/** confirmFixed when staff last reviewed the "Looks fixed" answers; newer ones flag it. */
	fixReviewedCount?: number;
	/** How on_report_created's photo check went; 'checked' once staff looked at it by eye. */
	imageAnalysis?: ImageAnalysis;
}

/** Metres covered by the full width/height of the mobile app's neighbourhood map. */
const MAP_SPAN_METRES = 3000;

export function mapDistance(a: { x: number; y: number }, b: { x: number; y: number }) {
	return Math.hypot(a.x - b.x, a.y - b.y) * MAP_SPAN_METRES;
}

type LatLng = { latitude: number; longitude: number };

/** Metres between two GPS points (haversine), same as the app and functions/scoring.py. */
function gpsDistance(a: LatLng, b: LatLng) {
	const rad = Math.PI / 180;
	const h =
		Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2 +
		Math.cos(a.latitude * rad) *
			Math.cos(b.latitude * rad) *
			Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2;
	return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/** Metres between two reports: GPS when both have it, else their positions on the map drawing. */
export function reportDistance(
	a: { map: { x: number; y: number }; location?: LatLng },
	b: { map: { x: number; y: number }; location?: LatLng }
) {
	return a.location && b.location ? gpsDistance(a.location, b.location) : mapDistance(a.map, b.map);
}

export const DAY_MS = 24 * 60 * 60 * 1000;

export interface ImageAnalysis {
	status: 'pending' | 'done' | 'failed' | 'checked';
	error?: string;
	updatedAt?: Date;
	checkedBy?: string;
}

/**
 * A check still 'pending' after this long timed out (the function's timeout is 120 s).
 * Must match ANALYSIS_TIMEOUT_SEC in functions/main.py.
 */
export const ANALYSIS_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Why staff should look at this report's photos themselves, or null. The photo check failed,
 * or timed out; duplicate suggestions for it then rest on distance and time alone.
 */
export function manualCheckReason(d: ReportDoc, now = Date.now()): string | null {
	const analysis = d.imageAnalysis;
	if (!analysis) return null;
	if (analysis.status === 'failed') return analysis.error || 'Photo analysis failed';
	if (
		analysis.status === 'pending' &&
		analysis.updatedAt &&
		now - analysis.updatedAt.getTime() > ANALYSIS_TIMEOUT_MS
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

export const reportRef = (id: string) => doc(db, 'reports', id);

/** duplicateSuggestions/{reportId}_{groupId}: the staff decision on one suggested match. */
export const suggestionRef = (reportId: string, groupId: string) =>
	doc(db, 'duplicateSuggestions', `${reportId}_${groupId}`);

const toDate = (value: unknown): Date | undefined =>
	(value as Timestamp | undefined)?.toDate?.() ?? undefined;

function toReportDoc(id: string, data: DocumentData): ReportDoc {
	return {
		...(data as Omit<
			ReportDoc,
			'id' | 'createdAt' | 'verifiedAtTs' | 'resolvedAtTs' | 'imageAnalysis'
		>),
		id,
		reportCount: data.reportCount ?? 1,
		map: data.map ?? { x: 0.5, y: 0.5 },
		location:
			typeof data.location?.latitude === 'number' && typeof data.location?.longitude === 'number'
				? {
						latitude: data.location.latitude,
						longitude: data.location.longitude
					}
				: undefined,
		createdAt: toDate(data.createdAt) ?? new Date(),
		verifiedAtTs: toDate(data.verifiedAtTs),
		resolvedAtTs: toDate(data.resolvedAtTs),
		imageAnalysis: data.imageAnalysis
			? {
					...(data.imageAnalysis as Omit<ImageAnalysis, 'updatedAt'>),
					updatedAt: toDate(data.imageAnalysis.updatedAt)
				}
			: undefined
	};
}

/** Live copy of every report, shared by the queue and duplicate review. */
class ReportsState {
	docs = $state<ReportDoc[]>([]);
	loaded = $state(false);
	error = $state<string | null>(null);
	/** Ticks every minute, so time-based flags (a timed-out photo check) update on their own. */
	now = $state(Date.now());

	/** Starts listening; returns a function that stops. Call once signed in as staff. */
	start() {
		const tick = setInterval(() => (this.now = Date.now()), 60_000);
		// shortcut: loads every report ever filed (thumbnails up to 60 KB each) on every tab; once
		// opening the dashboard gets slow, listen to open reports plus the last 90 days and load
		// older ones only on the All reports page.
		const unsubscribe = onSnapshot(
			collection(db, 'reports'),
			(snap) => {
				this.docs = snap.docs.map((d) =>
					toReportDoc(d.id, d.data({ serverTimestamps: 'estimate' }))
				);
				this.loaded = true;
				this.error = null;
			},
			(error) => {
				console.warn('[reports] Could not load reports:', error);
				this.error = 'Couldn’t load reports. Check your connection and staff access.';
			}
		);
		return () => {
			clearInterval(tick);
			unsubscribe();
		};
	}

	stop() {
		this.docs = [];
		this.loaded = false;
	}

	byId(id: string) {
		return this.docs.find((d) => d.id === id);
	}

	/** Merged reports by group id, oldest first. Built once per snapshot, not once per group. */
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
