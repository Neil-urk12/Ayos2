import { SvelteSet } from 'svelte/reactivity';

import { photos } from './photos.svelte.ts';
import { queue } from './queue.svelte.ts';
import {
	categoryLabels,
	DAY_MS,
	formatDay,
	formatDayTime,
	manualCheckReason,
	reportDistance,
	reports,
	statusLabels,
	type LatLng,
	type ReportDoc
} from './reports.svelte.ts';
import { settings } from './settings.svelte.ts';

export type DuplicateDecision = 'confirmed' | 'rejected' | 'recurrence' | 'skipped';

export interface DuplicateSuggestion {
	id: string;
	newReport: {
		code: string;
		quote: string;
		category: string;
		street: string;
		reportedAt: string;
		gpsAccuracy: string;
		note: string;
	};
	existingGroup: {
		code: string;
		reportCount: number;
		title: string;
		category: string;
		street: string;
		firstReported: string;
		status: string;
	};
	metrics: {
		badge: string;
		/** null when the photos haven't been compared. */
		imageSimilarity: number | null;
		/** Why the photos weren't compared (analysis failed or timed out), or null. */
		manualCheck: string | null;
		distanceMeters: number;
		maxRadiusMeters: number;
		timeGapDays: number;
		maxWindowDays: number;
		combinedScore: number;
	};
	schematicCoords: {
		newDot: { x: string; y: string };
		groupDot: { x: string; y: string };
	};
}

/**
 * Combined score, 0–1, with the weights admins set: closeness in space and time, plus photo
 * similarity when the photos have been compared. Capped, because rounding can put a perfect match
 * just above 1, and the API refuses a decision with a score like that.
 */
function matchScore(distance: number, gapDays: number, imageSimilarity: number | null) {
	const d = settings.current.duplicates;
	const closeness =
		d.distanceWeight * (1 - distance / d.radiusMeters) +
		d.timeWeight * (1 - gapDays / d.windowDays);
	const total = d.imageWeight + d.distanceWeight + d.timeWeight;
	if (imageSimilarity === null || total <= 0) return Math.min(1, closeness);
	return Math.min(1, (d.imageWeight * imageSimilarity + closeness) / total);
}

const METRES_PER_DEGREE = 111_195;

/** How many metres east and south of `from` the other point is; plenty exact at street scale. */
function offsetMetres(from: LatLng, to: LatLng) {
	return {
		east:
			(to.longitude - from.longitude) *
			METRES_PER_DEGREE *
			Math.cos((from.latitude * Math.PI) / 180),
		south: (from.latitude - to.latitude) * METRES_PER_DEGREE
	};
}

/** Position on the location schematic, as a % string, relative to the new report at 50%. */
function schematicOffset(metres: number, centre: number) {
	const pct = centre + (metres / settings.current.duplicates.radiusMeters) * 20;
	return `${Math.min(95, Math.max(5, Math.round(pct)))}%`;
}

function buildSuggestion(
	report: ReportDoc,
	group: ReportDoc,
	distance: number,
	gapDays: number,
	score: number,
	imageSimilarity: number | null
): DuplicateSuggestion {
	const offset = offsetMetres(report, group);
	return {
		id: `${report.id}->${group.id}`,
		newReport: {
			code: report.id,
			quote: report.description ? `"${report.description}"` : 'No description given.',
			category: categoryLabels[report.category] ?? report.category,
			street: report.street,
			reportedAt: formatDayTime(report.createdAt),
			gpsAccuracy:
				report.accuracy === 0
					? 'Location pinned on the map by the resident'
					: `GPS accuracy ±${Math.round(report.accuracy)} m`,
			note: report.danger ? 'Resident marked: danger to people' : 'Not marked as a danger'
		},
		existingGroup: {
			code: group.id,
			reportCount: group.reportCount,
			title: group.description.trim() || group.title,
			category: categoryLabels[group.category] ?? group.category,
			street: group.street,
			firstReported: formatDay(group.createdAt),
			status: statusLabels[group.status]
		},
		metrics: {
			badge: group.status === 'resolved' ? 'Possible recurrence' : 'Likely duplicate',
			imageSimilarity,
			manualCheck: manualCheckReason(report, reports.now),
			distanceMeters: Math.round(distance),
			maxRadiusMeters: settings.current.duplicates.radiusMeters,
			timeGapDays: gapDays,
			maxWindowDays: settings.current.duplicates.windowDays,
			combinedScore: score
		},
		schematicCoords: {
			newDot: { x: '50%', y: '51%' },
			groupDot: {
				x: schematicOffset(offset.east, 50),
				y: schematicOffset(offset.south, 51)
			}
		}
	};
}

/** For each unreviewed report, its best-scoring older group nearby in the same category. */
export function findSuggestions(
	docs: ReportDoc[],
	skipped: ReadonlySet<string>
): DuplicateSuggestion[] {
	const { radiusMeters, windowDays, threshold } = settings.current.duplicates;
	// Oldest first, so each report only walks back through the groups inside the time window.
	// Removed reports were taken down as invalid: neither suggested nor matched against.
	const groups = docs
		.filter((d) => !d.mergedInto && d.status !== 'removed')
		.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
	const suggestions: DuplicateSuggestion[] = [];

	for (const [index, report] of groups.entries()) {
		if (report.status === 'resolved' || report.recurrenceOf) continue;
		const time = report.createdAt.getTime();
		// Groups created at the same instant can match too; they may sort after the report.
		let start = index;
		while (start + 1 < groups.length && groups[start + 1].createdAt.getTime() === time) start++;
		let best: {
			group: ReportDoc;
			distance: number;
			gapDays: number;
			score: number;
			image: number | null;
		} | null = null;

		for (let i = start; i >= 0; i--) {
			const group = groups[i];
			const gapDays = Math.floor((time - group.createdAt.getTime()) / DAY_MS);
			if (gapDays > windowDays) break; // Every group before this one is older still.
			if (group.id === report.id || group.category !== report.category) continue;
			if (report.notDuplicateOf.includes(group.id)) continue;
			if (skipped.has(`${report.id}->${group.id}`)) continue;

			const distance = reportDistance(report, group);
			if (distance > radiusMeters) continue;

			const image = report.imageScores[group.id] ?? null;
			const score = matchScore(distance, gapDays, image);
			if (score >= threshold && (!best || score > best.score)) {
				best = { group, distance, gapDays, score, image };
			}
		}

		if (best) {
			suggestions.push(
				buildSuggestion(report, best.group, best.distance, best.gapDays, best.score, best.image)
			);
		}
	}

	// Already oldest waiting first, because groups is.
	return suggestions;
}

/** How long a suggestion is on screen before staff can decide on it. */
export const PAUSE_MS = 500;

class DuplicateReviewState {
	/** Suggestions skipped or decided on since the page was loaded, as "reportId->groupId". */
	skipped = new SvelteSet<string>();
	activePhotoIndex = $state(0);

	suggestions = $derived(findSuggestions(reports.docs, this.skipped));
	totalCount = $derived(this.suggestions.length);

	/** The report under review. The list can change while staff look at it, and it must stay put. */
	#reportId = $state<string | null>(null);
	/** The group it's shown with. */
	#groupId = $state<string | null>(null);
	/** Where it was in the list, to go on with the next one when it drops out. */
	#lastIndex = $state(0);
	currentIndex = $derived.by(() => {
		const index = this.suggestions.findIndex((s) => s.newReport.code === this.#reportId);
		if (index >= 0) return index;
		return this.#lastIndex < this.totalCount ? this.#lastIndex : 0;
	});
	current = $derived.by((): DuplicateSuggestion | undefined => {
		const best = this.suggestions[this.currentIndex];
		const [reportId, groupId] = [this.#reportId, this.#groupId];
		if (best?.newReport.code !== reportId || best?.existingGroup.code === groupId) return best;
		// Another group matches better now, say because the photos have been compared. Staff are still
		// looking at this one, and could merge it into the wrong group if it changed under their hands.
		const pair = reports.docs.filter((d) => d.id === reportId || d.id === groupId);
		return findSuggestions(pair, this.skipped).find((s) => s.newReport.code === reportId) ?? best;
	});
	displayNumber = $derived(this.totalCount === 0 ? 0 : this.currentIndex + 1);

	/** Whether a change to one of the two groups is being saved. Deciding has to wait for it. */
	saving = $derived(
		[this.current?.newReport.code, this.current?.existingGroup.code].some(
			(id) => id && queue.saving[id]
		)
	);

	/** Set when a suggestion has only just appeared, maybe under the second press of a double click. */
	#justShown = $state(false);
	#pause: ReturnType<typeof setTimeout> | undefined;
	/** Whether staff can decide on the suggestion, or skip it. */
	ready = $derived(!this.saving && !this.#justShown);

	/** Stays on the suggestion at `index`. The page calls it with the one it's showing. */
	show(index: number) {
		this.#lastIndex = index;
		const reportId = this.suggestions[index]?.newReport.code ?? null;
		if (reportId !== this.#reportId) {
			this.#reportId = reportId;
			this.#groupId = null;
		}
		const groupId = this.current?.existingGroup.code ?? null;
		if (groupId === this.#groupId) return;
		this.#groupId = groupId;
		this.activePhotoIndex = 0;
		this.#justShown = true;
		clearTimeout(this.#pause);
		this.#pause = setTimeout(() => (this.#justShown = false), PAUSE_MS);
	}

	/** "Oldest waiting 6 h" for the queue KPI, or null when nothing is waiting. */
	oldestWaitingLabel = $derived.by(() => {
		const first = this.suggestions[0] && reports.byId(this.suggestions[0].newReport.code);
		if (!first) return null;
		const hours = Math.floor((Date.now() - first.createdAt.getTime()) / 3_600_000);
		return hours < 48
			? `Oldest waiting ${hours} h`
			: `Oldest waiting ${Math.floor(hours / 24)} days`;
	});

	nextPhoto() {
		const count = photos.of(this.current?.existingGroup.code ?? '')?.photos?.length ?? 0;
		if (count > 0) this.activePhotoIndex = (this.activePhotoIndex + 1) % count;
	}

	previous() {
		if (this.totalCount <= 1) return;
		this.show((this.currentIndex - 1 + this.totalCount) % this.totalCount);
	}

	/** Skipping only hides the suggestion until the page is reloaded. The others are saved. */
	async resolve(decision: DuplicateDecision) {
		const target = this.current;
		if (!target || !this.ready) return;
		const [reportId, groupId] = [target.newReport.code, target.existingGroup.code];
		if (decision === 'skipped') queue.tell(`Skipped ${reportId} for now.`);
		else {
			const saved = await queue.decideDuplicate(
				reportId,
				groupId,
				decision,
				target.metrics.combinedScore
			);
			if (!saved) return;
		}
		// Also after saving: that it isn't a duplicate only shows in the next list that's loaded.
		this.skipped.add(target.id);
	}
}

export const duplicates = new DuplicateReviewState();
