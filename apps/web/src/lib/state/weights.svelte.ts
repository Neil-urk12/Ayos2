import { priorityScore } from './queue.svelte.ts';
import {
	DEFAULT_SETTINGS,
	settings,
	type SavedSettings,
	type Settings
} from './settings.svelte.ts';

/** What admins are told instead of the weights being saved, until that's connected to the API. */
export const NOT_SAVED = 'Not saved. Saving the weights still has to be moved to the new server.';

export interface WeightFactor {
	/** Same keys as the settings' `weights`. */
	id: keyof Settings['weights'];
	label: string;
	description: string;
	weight: number; // 0.00 – 1.00
}

class WeightsState {
	factors = $state<WeightFactor[]>([
		{
			id: 'severity',
			label: 'Severity',
			description: 'Staff-verified physical damage rating (1 to 5 scale).',
			weight: DEFAULT_SETTINGS.weights.severity
		},
		{
			id: 'safety',
			label: 'Public safety impact',
			description: 'Proximity to schools, jeepney stops, or resident danger flags.',
			weight: DEFAULT_SETTINGS.weights.safety
		},
		{
			id: 'age',
			label: 'Issue age',
			description: 'Days elapsed since the first report in the group was submitted.',
			weight: DEFAULT_SETTINGS.weights.age
		},
		{
			id: 'reports',
			label: 'Corroborating reports',
			description: 'Number of distinct citizen reports merged into the issue group.',
			weight: DEFAULT_SETTINGS.weights.reports
		}
	]);

	criticalThreshold = $state(DEFAULT_SETTINGS.criticalThreshold);
	duplicateScoreThreshold = $state(DEFAULT_SETTINGS.duplicates.threshold);
	clusterRadiusMeters = $state(DEFAULT_SETTINGS.duplicates.radiusMeters);
	recurrenceWindowDays = $state(DEFAULT_SETTINGS.duplicates.windowDays);
	savedNotice = $state<string | null>(null);
	noticeIsError = $state(false);
	saving = $state(false);

	totalWeight = $derived(
		Number(this.factors.reduce((sum, item) => sum + Number(item.weight || 0), 0).toFixed(2))
	);

	isBalanced = $derived(Math.abs(this.totalWeight - 1.0) < 0.005);

	// Live preview using the sample "Deep pothole, northbound lane" inputs (Severity 4/5, High
	// safety, 9 days, 6 reports), scored by the queue's own formula with the unsaved weights.
	previewScore = $derived.by(() => {
		const w = Object.fromEntries(
			this.factors.map((f) => [f.id, Number(f.weight || 0)])
		) as Settings['weights'];
		return Math.min(100, Math.max(0, priorityScore(4, 'High', 9, 6, w)));
	});

	/**
	 * The saved settings that the form was filled from. Saving has to start from these, not from
	 * settings.current: their updatedAt is how the API notices that someone else saved meanwhile.
	 */
	#base: SavedSettings | null = null;

	/** Whether the form says something else than the settings it was filled from. */
	#edited(base: Settings) {
		return (
			this.factors.some((f) => f.weight !== base.weights[f.id]) ||
			this.criticalThreshold !== base.criticalThreshold ||
			this.duplicateScoreThreshold !== base.duplicates.threshold ||
			this.clusterRadiusMeters !== base.duplicates.radiusMeters ||
			this.recurrenceWindowDays !== base.duplicates.windowDays
		);
	}

	/** Shows the saved settings in the form, unless that would wipe unsaved edits. */
	sync(saved: SavedSettings) {
		if (this.#base && this.#edited(this.#base)) return;
		this.#base = saved;
		this.#fill(saved);
	}

	/** Forgets unsaved edits when the page closes: back on it, they'd look like what's saved. */
	close() {
		this.#base = null;
		this.savedNotice = null;
	}

	#fill(s: Settings) {
		for (const factor of this.factors) {
			factor.weight = s.weights[factor.id];
		}
		this.criticalThreshold = s.criticalThreshold;
		this.duplicateScoreThreshold = s.duplicates.threshold;
		this.clusterRadiusMeters = s.duplicates.radiusMeters;
		this.recurrenceWindowDays = s.duplicates.windowDays;
	}

	resetDefaults() {
		this.#fill(DEFAULT_SETTINGS);
		this.notify('Default weights restored. Save to apply them.');
	}

	notify(message: string, isError = false) {
		this.savedNotice = message;
		this.noticeIsError = isError;
	}

	/**
	 * Doesn't reach the API yet: PUT /api/settings with every field and the updatedAt of #base. That
	 * includes duplicates.distanceWeight, timeWeight and imageWeight, which this page doesn't show.
	 * It answers with the new updatedAt, or 409 CHANGED if someone else saved since.
	 */
	async saveChanges() {
		// Same ranges as the page's inputs. Typed values skip min/max, and empty ones bind as null.
		const checks: [unknown, number, number][] = [
			...this.factors.map((f): [unknown, number, number] => [f.weight, 0, 1]),
			[this.criticalThreshold, 50, 100],
			[this.duplicateScoreThreshold, 0.5, 0.99],
			[this.clusterRadiusMeters, 10, 200],
			[this.recurrenceWindowDays, 7, 90]
		];
		const inRange = ([v, min, max]: [unknown, number, number]) =>
			typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
		if (!checks.every(inRange)) {
			this.notify(
				'Values out of range: weights 0–1, critical cutoff 50–100, match score 0.50–0.99, radius 10–200 m, window 7–90 days.',
				true
			);
			return;
		}
		// Until the API answers, the form holds defaults; saving them would overwrite real values.
		if (!settings.loaded || !this.isBalanced || this.saving) return;
		this.notify(NOT_SAVED, true);
	}
}

export const weights = new WeightsState();
