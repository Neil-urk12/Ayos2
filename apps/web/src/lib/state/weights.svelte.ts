import { ApiError } from '#lib/api.ts';
import { staff } from './auth.svelte.ts';
import { failureText, priorityScore, queue } from './queue.svelte.ts';
import {
	DEFAULT_SETTINGS,
	settings,
	type SavedSettings,
	type Settings
} from './settings.svelte.ts';

export interface WeightFactor {
	/** Same keys as the settings' `weights`. */
	id: keyof Settings['weights'];
	label: string;
	description: string;
	weight: number; // 0.00 – 1.00
}

/** Whether two settings have the same values, whenever they were saved. */
function same(a: Settings, b: Settings) {
	const values = ({ weights: w, criticalThreshold, duplicates: d }: Settings) => [
		...[w.severity, w.safety, w.age, w.reports, criticalThreshold],
		...[d.radiusMeters, d.windowDays, d.threshold, d.distanceWeight, d.timeWeight, d.imageWeight]
	];
	return values(a).join() === values(b).join();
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
	 * The saved settings that the form was filled from. Saving starts from these, not from
	 * settings.current: their updatedAt is how the API notices that someone else saved meanwhile.
	 */
	#base = $state.raw<SavedSettings | null>(null);
	/** What they saved since then without an answer. One of these may have been saved. */
	#unanswered: Settings[] = [];
	#open = false;

	/** Whether the form says something else than the settings it was filled from. */
	edited = $derived(this.#base !== null && !same(this.#form(this.#base), this.#base));

	/** Until the API answers, the form holds defaults; saving them would overwrite real values. */
	editable = $derived(settings.loaded && staff.isAdmin);

	canSave = $derived(this.editable && this.edited && this.isBalanced && !this.saving);

	/** Whether the form still starts from older settings, because it had unsaved edits. */
	outdated = $derived(
		!this.saving && this.#base !== null && this.#base.updatedAt !== settings.current.updatedAt
	);

	/**
	 * Shows the saved settings in the form, unless that would wipe unsaved edits. The page calls it
	 * when it opens, and when the settings or the person's role change.
	 */
	sync() {
		this.#open = true;
		// How the save went comes first. It calls this again.
		if (this.saving) return;
		const { current } = settings;
		if (this.outdated && this.#unanswered.some((sent) => same(sent, current))) {
			this.#startFrom(current);
			queue.tell(
				this.edited
					? 'The priority weights were saved after all, but not what you changed since.'
					: 'The priority weights were saved after all.'
			);
		}
		if (this.edited) {
			// When they signed out, the page is about to close.
			if (staff.isAdmin || !staff.signedIn) return;
			// They can't save them any more, and would take them for the real settings.
			queue.tell(
				'Your unsaved changes to the priority weights were removed: you’re no longer an administrator.'
			);
		}
		this.showSaved();
	}

	/** Shows the saved settings in place of what's in the form. */
	showSaved() {
		this.#startFrom(settings.current);
		this.#fill(settings.current);
	}

	/**
	 * Forgets unsaved edits when the page closes: back on it, they'd look like what's saved. While
	 * they're being saved they stay, for if the person comes back before the answer.
	 */
	close() {
		this.#open = false;
		if (!this.saving) this.#startFrom(null);
	}

	#startFrom(saved: SavedSettings | null) {
		this.#base = saved;
		this.#unanswered = [];
	}

	/** What's in the form, with the rest from the settings it was filled from. */
	#form(base: SavedSettings): SavedSettings {
		return {
			weights: Object.fromEntries(this.factors.map((f) => [f.id, f.weight])) as Settings['weights'],
			criticalThreshold: this.criticalThreshold,
			duplicates: {
				...base.duplicates,
				threshold: this.duplicateScoreThreshold,
				radiusMeters: this.clusterRadiusMeters,
				windowDays: this.recurrenceWindowDays
			},
			updatedAt: base.updatedAt
		};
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

	/** Only what the page shows. */
	resetDefaults() {
		// Not during a save, which would then seem to have saved the defaults.
		if (!this.editable || this.saving) return;
		this.#fill(DEFAULT_SETTINGS);
		const { current } = settings;
		queue.tell(
			same(this.#form(current), current)
				? 'The saved values are the default ones already.'
				: 'Filled in the default values. They aren’t used until you save them.'
		);
	}

	/** Says how it went where every page shows it, as they may leave this one before the answer. */
	async saveChanges() {
		if (!this.editable || !this.edited || this.saving) return;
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
			queue.tell(
				'Values out of range: weights 0–1, critical cutoff 50–100, match score 0.50–0.99, radius 10–200 m, window 7–90 days.'
			);
			return;
		}
		if (!this.isBalanced) return;
		const next = this.#form(this.#base!);
		this.saving = true;
		queue.clearFeedback();
		try {
			// What they changed since is an edit of what's saved now.
			this.#startFrom(await this.#save(next));
			queue.say('Saved the priority weights.');
		} catch (error) {
			console.warn('[weights] Couldn’t save the settings:', error);
			queue.say(
				error instanceof ApiError && error.code === 'CHANGED'
					? 'Couldn’t save the priority weights: someone else saved newer settings meanwhile.'
					: failureText(
							'save the priority weights',
							error,
							// Also right on another page. Trying again never overwrites a colleague's settings.
							'Try again if the Priority weights page has unsaved changes or still shows the old values.'
						)
			);
		} finally {
			this.saving = false;
			if (this.#open) this.sync();
			else this.close();
		}
	}

	async #save(next: SavedSettings): Promise<SavedSettings> {
		try {
			return await settings.save(next);
		} catch (error) {
			const refused = error instanceof ApiError && error.status >= 400 && error.status < 500;
			if (!refused) this.#unanswered.push(next);
			const { current } = settings;
			if (current.updatedAt === next.updatedAt) throw error;
			// It was saved: the answer got lost, or it was an earlier try that worked.
			if (same(current, next)) return current;
			// What they saved before was in the way, not a colleague's change. They hadn't had an answer.
			const own = this.#unanswered.some((sent) => same(sent, current));
			if (own && error instanceof ApiError && error.code === 'CHANGED') {
				this.#startFrom(current);
				return this.#save({ ...next, updatedAt: current.updatedAt });
			}
			throw error;
		}
	}
}

export const weights = new WeightsState();
