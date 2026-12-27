import { ApiError } from '#lib/api.ts';
import { poll, type Polling } from '#lib/poll.ts';
import { staff } from './auth.svelte.ts';

/**
 * Priority weights and duplicate thresholds, until an admin changes them. Placeholders until
 * agreed with the LGU. Same values as DEFAULT_PRIORITY_SETTINGS in apps/api/src/settings.ts, which
 * fills in anything missing or unusable itself.
 */
export const DEFAULT_SETTINGS = {
	weights: { severity: 0.35, safety: 0.3, age: 0.15, reports: 0.2 },
	/** Priority score at or above which an issue counts as critical. */
	criticalThreshold: 80,
	duplicates: {
		/** Reports further apart than this are never suggested. */
		radiusMeters: 30,
		/** Reports further apart in time than this are never suggested. */
		windowDays: 30,
		/** Combined score at or above which a match is suggested. */
		threshold: 0.75,
		/** How distance and time gap make up the combined score; must sum to 1. */
		distanceWeight: 0.6,
		timeWeight: 0.4,
		/** Weight of photo similarity, when the photos have been compared. */
		imageWeight: 0.4
	}
};

export type Settings = typeof DEFAULT_SETTINGS;
/** The settings, and when they were last saved: null if they never were, and these are defaults. */
export type SavedSettings = Settings & { updatedAt: string | null };

class SettingsState {
	/** Replaced as a whole, and only when someone saved: the weights page's form starts from it. */
	current = $state.raw<SavedSettings>({ ...DEFAULT_SETTINGS, updatedAt: null });
	/** True once the API has answered; until then `current` is only the defaults. */
	loaded = $state(false);
	/** Set while they have never loaded, so scores rest on the defaults. */
	error = $state<string | null>(null);

	#polling: Polling | null = null;

	/** Starts polling; returns a function that stops. Call once signed in as staff. */
	start() {
		const polling = poll(
			(signal) => staff.request<SavedSettings>('/api/settings', { signal }),
			(saved) => {
				this.error = null;
				if (this.loaded && saved.updatedAt === this.current.updatedAt) return;
				this.current = saved;
				this.loaded = true;
			},
			(error) => {
				console.warn('[settings] Could not load settings:', error);
				// Later on, the ones loaded before still hold.
				if (!this.loaded)
					this.error =
						'Couldn’t load the priority settings. Scores use the default weights for now.';
			}
		);
		this.#polling = polling;
		return () => {
			polling.stop();
			this.#polling = null;
		};
	}

	/**
	 * Saves the settings and uses them at once. `next` has the updatedAt of the ones it's based on, so
	 * the API can refuse it if someone else saved since. Throws if it didn't work, or may not have, and
	 * then loads the settings again. When they were CHANGED, it throws once it has the new ones.
	 */
	async save(next: SavedSettings) {
		try {
			const saved = await staff.request<SavedSettings>('/api/settings', {
				method: 'PUT',
				body: next
			});
			// A poll during the save can already have brought what a colleague saved after it.
			if (saved.updatedAt! > (this.current.updatedAt ?? '')) this.current = saved;
			// One that's still on its way may have the settings from before.
			if (this.#polling?.loading()) this.#polling.refresh();
			return saved;
		} catch (error) {
			const loaded = staff.signedIn && this.#polling?.refresh();
			if (error instanceof ApiError && error.code === 'CHANGED') await loaded;
			throw error;
		}
	}
}

export const settings = new SettingsState();
