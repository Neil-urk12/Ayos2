import { collection, onSnapshot, type Timestamp } from 'firebase/firestore';
import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import { db } from '#lib/firebase.ts';
import { reports } from './reports.svelte.ts';

/**
 * Report photos, read live from reports/{id}/photos/{uid}_{n}. The mobile app stores them
 * in Firestore as JPEG data URIs (apps/mobile/src/lib/firebase/photos.ts), not in Cloud
 * Storage, so an <img src> can use them directly.
 */
export interface ReportPhoto {
	id: string;
	reportId: string;
	src: string;
	createdAt: number;
}

interface Entry {
	photos: ReportPhoto[] | null; // null while the first snapshot is loading
	refs: number;
	unsubscribe: () => void;
}

class PhotosState {
	#entries = new SvelteMap<string, Entry>();

	/** Listens to the photos of `reportIds` until the returned function is called. */
	watch(reportIds: string[]) {
		const ids = [...new Set(reportIds)];
		// untrack: called from $effect, and #retain reads and writes #entries; tracking that
		// would rerun the effect on every write (an endless loop that freezes the page).
		untrack(() => {
			for (const id of ids) this.#retain(id);
		});
		return () =>
			untrack(() => {
				for (const id of ids) this.#release(id);
			});
	}

	#retain(reportId: string) {
		const existing = this.#entries.get(reportId);
		if (existing) {
			existing.refs += 1;
			return;
		}
		const entry: Entry = { photos: null, refs: 1, unsubscribe: () => {} };
		this.#entries.set(reportId, entry);
		entry.unsubscribe = onSnapshot(
			collection(db, 'reports', reportId, 'photos'),
			(snap) => {
				const photos = snap.docs
					.map((d) => {
						const data = d.data({ serverTimestamps: 'estimate' });
						return {
							id: d.id,
							reportId,
							src: typeof data.data === 'string' ? data.data : '',
							createdAt: (data.createdAt as Timestamp | undefined)?.toMillis?.() ?? 0
						};
					})
					.filter((p) => p.src.startsWith('data:image/'))
					.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
				const current = this.#entries.get(reportId);
				if (current) this.#entries.set(reportId, { ...current, photos });
			},
			(error) => {
				console.warn(`[photos] Could not load photos for ${reportId}:`, error);
				const current = this.#entries.get(reportId);
				if (current) this.#entries.set(reportId, { ...current, photos: [] });
			}
		);
	}

	#release(reportId: string) {
		const entry = this.#entries.get(reportId);
		if (!entry) return;
		entry.refs -= 1;
		if (entry.refs > 0) return;
		entry.unsubscribe();
		this.#entries.delete(reportId);
	}

	/**
	 * Photos of the given reports, in order; the report's thumbnail stands in when it has no
	 * full photos. null while any of them is still loading and nothing has arrived yet.
	 */
	forReports(reportIds: string[]): ReportPhoto[] | null {
		let loading = false;
		const all: ReportPhoto[] = [];
		for (const id of reportIds) {
			const photos = this.#entries.get(id)?.photos;
			if (photos === null || photos === undefined) {
				loading = true;
				continue;
			}
			if (photos.length > 0) all.push(...photos);
			else {
				const thumbnail = reports.byId(id)?.thumbnail;
				if (thumbnail?.startsWith('data:image/')) {
					all.push({ id: `${id}_thumbnail`, reportId: id, src: thumbnail, createdAt: 0 });
				}
			}
		}
		return loading && all.length === 0 ? null : all;
	}
}

export const photos = new PhotosState();
