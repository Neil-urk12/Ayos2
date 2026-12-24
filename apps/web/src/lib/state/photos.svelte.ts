import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import { poll } from '#lib/poll.ts';
import { staff } from './auth.svelte.ts';

export interface ReportPhoto {
	id: string;
	/** The report in the group that it was added to. */
	reportId: string;
	url: string;
}

interface GroupPhotos {
	/** Oldest report first; null until they have loaded. */
	photos: ReportPhoto[] | null;
	/** The last load failed. */
	failed: boolean;
}

/** The photos of the issue groups on screen, by the id of the group's lead report. */
class PhotosState {
	#groups = new SvelteMap<string, GroupPhotos>();

	/** Keeps the photos of these groups up to date until the returned function is called. */
	watch(leadIds: string[]) {
		// untrack: called from $effect, and tracking #groups would rerun the effect on every load.
		return untrack(() => {
			const stops = leadIds.map((id) => {
				this.#groups.set(id, { photos: null, failed: false });
				const { stop } = poll(
					(signal) =>
						staff.request<{ photos: ReportPhoto[] }>(
							`/api/staff/reports/${encodeURIComponent(id)}/photos`,
							{ signal }
						),
					({ photos }) => this.#groups.set(id, { photos, failed: false }),
					(error) => {
						console.warn(`[photos] Could not load the photos of ${id}:`, error);
						this.#groups.set(id, { photos: this.of(id)?.photos ?? null, failed: true });
					}
				);
				return stop;
			});
			return () => {
				for (const stop of stops) stop();
				for (const id of leadIds) this.#groups.delete(id);
			};
		});
	}

	/** Undefined unless the group is being watched. */
	of(leadId: string) {
		return this.#groups.get(leadId);
	}
}

export const photos = new PhotosState();
