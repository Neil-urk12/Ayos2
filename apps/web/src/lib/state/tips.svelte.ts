import {
	addDoc,
	collection,
	deleteDoc,
	doc,
	onSnapshot,
	serverTimestamp,
	updateDoc
} from 'firebase/firestore';

import { db } from '#lib/firebase.ts';

/**
 * tips/{tipId}: the road safety tips on the mobile app's Safety tips tab (FR-13), edited here
 * by LGU admins (FR-21). Same shape the app reads in apps/mobile/src/lib/firebase/tips.ts.
 */
export interface Tip {
	id: string;
	/** A Safety tips tab, or 'all' for every tab. */
	audience: Audience;
	/** Position within its tab, lowest first. */
	order: number;
	icon: TipIcon;
	category: string;
	title: string;
	body: string;
}

export type Audience = 'motorists' | 'cyclists' | 'pedestrians' | 'all';
export type TipDraft = Omit<Tip, 'id'>;

export const audienceLabels: Record<Audience, string> = {
	motorists: 'Motorists',
	cyclists: 'Cyclists',
	pedestrians: 'Pedestrians',
	all: 'Everyone (all tabs)'
};

/** Icons the mobile app can draw for a tip (others fall back to 'shield'). */
export const tipIcons = ['shield', 'alert', 'bulb', 'camera', 'droplet', 'pin'] as const;
export type TipIcon = (typeof tipIcons)[number];

export const iconLabels: Record<TipIcon, string> = {
	shield: 'Shield (general safety)',
	alert: 'Warning',
	bulb: 'Light bulb (visibility, streetlights)',
	camera: 'Camera (reporting)',
	droplet: 'Water drop (drainage, flooding)',
	pin: 'Map pin (location, navigation)'
};

/** Limits for the form; generous for the mobile card layout. */
export const LIMITS = { category: 40, title: 120, body: 600 };

const audiences = Object.keys(audienceLabels) as Audience[];

function toTip(id: string, data: Record<string, unknown>): Tip {
	const audience = String(data.audience ?? 'all') as Audience;
	const icon = String(data.icon ?? 'shield') as TipIcon;
	return {
		id,
		audience: audiences.includes(audience) ? audience : 'all',
		order: Number(data.order ?? 0),
		icon: tipIcons.includes(icon) ? icon : 'shield',
		category: String(data.category ?? ''),
		title: String(data.title ?? ''),
		body: String(data.body ?? '')
	};
}

function errorText(error: unknown) {
	return (error as { code?: string }).code === 'permission-denied'
		? 'Only LGU admins can change tips.'
		: 'Couldn’t save. Check your connection and try again.';
}

class TipsState {
	items = $state<Tip[]>([]);
	loaded = $state(false);
	error = $state<string | null>(null);
	notice = $state<{ text: string; isError: boolean } | null>(null);
	saving = $state(false);

	/** Tips by tab, in the order the app shows them. */
	byAudience = $derived(
		audiences.map((audience) => ({
			audience,
			tips: this.items
				.filter((t) => t.audience === audience)
				.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))
		}))
	);

	/** Listens to tips/; returns a function that stops. */
	start() {
		return onSnapshot(
			collection(db, 'tips'),
			(snap) => {
				this.items = snap.docs.map((d) => toTip(d.id, d.data()));
				this.loaded = true;
				this.error = null;
			},
			(error) => {
				console.warn('[tips] Could not load tips:', error);
				this.error = 'Couldn’t load tips. Check your connection and staff access.';
				this.loaded = true;
			}
		);
	}

	/** Next free position at the end of a tab. */
	nextOrder(audience: Audience) {
		const orders = this.items.filter((t) => t.audience === audience).map((t) => t.order);
		return orders.length === 0 ? 1 : Math.max(...orders) + 1;
	}

	/** What's wrong with the draft, or null if it can be saved. */
	validate(draft: TipDraft) {
		const fields: [string, string, number][] = [
			['Category', draft.category, LIMITS.category],
			['Title', draft.title, LIMITS.title],
			['Tip text', draft.body, LIMITS.body]
		];
		for (const [label, value, max] of fields) {
			if (!value.trim()) return `${label} is required.`;
			if (value.trim().length > max) return `${label} must be ${max} characters or fewer.`;
		}
		if (!Number.isFinite(draft.order)) return 'Position must be a number.';
		return null;
	}

	#clean(draft: TipDraft) {
		return {
			audience: draft.audience,
			order: Math.round(draft.order),
			icon: draft.icon,
			category: draft.category.trim(),
			title: draft.title.trim(),
			body: draft.body.trim(),
			updatedAt: serverTimestamp()
		};
	}

	/** Adds (no id) or updates a tip. Returns true when saved. */
	async save(draft: TipDraft, id?: string) {
		const problem = this.validate(draft);
		if (problem) {
			this.notice = { text: problem, isError: true };
			return false;
		}
		this.saving = true;
		try {
			if (id) await updateDoc(doc(db, 'tips', id), this.#clean(draft));
			else await addDoc(collection(db, 'tips'), this.#clean(draft));
			this.notice = {
				text: `${id ? 'Saved' : 'Added'} “${draft.title.trim()}”. It shows in the app right away.`,
				isError: false
			};
			return true;
		} catch (error) {
			console.warn('[tips] Could not save tip:', error);
			this.notice = { text: errorText(error), isError: true };
			return false;
		} finally {
			this.saving = false;
		}
	}

	async remove(tip: Tip) {
		this.saving = true;
		try {
			await deleteDoc(doc(db, 'tips', tip.id));
			this.notice = { text: `Deleted “${tip.title}”.`, isError: false };
			return true;
		} catch (error) {
			console.warn('[tips] Could not delete tip:', error);
			this.notice = { text: errorText(error), isError: true };
			return false;
		} finally {
			this.saving = false;
		}
	}
}

export const tips = new TipsState();
