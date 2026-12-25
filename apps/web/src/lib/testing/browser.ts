// What the state code needs from the browser and the API, for the tests, which run in Node.
import { vi } from 'vitest';

import type { ReportJson } from '#lib/state/reports.svelte.ts';

/** A tab that tests can hide and show, and whose connection can come back. */
export function fakeTab() {
	const document = Object.assign(new EventTarget(), { hidden: false });
	const window = new EventTarget();
	vi.stubGlobal('document', document);
	vi.stubGlobal('window', window);
	return {
		setHidden(hidden: boolean) {
			document.hidden = hidden;
			document.dispatchEvent(new Event('visibilitychange'));
		},
		comeOnline: () => window.dispatchEvent(new Event('online'))
	};
}

/** Whether the page starts over, and what it keeps for when it does. */
export function fakeReload() {
	const reload = vi.fn();
	const kept = new Map<string, string>();
	vi.stubGlobal('location', { reload });
	vi.stubGlobal('sessionStorage', {
		getItem: (key: string) => kept.get(key) ?? null,
		setItem: (key: string, value: string) => kept.set(key, value),
		removeItem: (key: string) => kept.delete(key)
	});
	return reload;
}

type Answer = Response | Promise<Response> | (() => Response | Promise<Response>);

export const json = (body: unknown, status = 200) => Response.json(body, { status });
export const signedOut = () => json({ code: 'SIGNED_OUT', message: 'Sign in first.' }, 401);
export const forbidden = () =>
	json({ code: 'FORBIDDEN', message: 'You don’t have permission.' }, 403);
/** What fetch does when the API can't be reached. */
export const unreachable = () => Promise.reject(new TypeError('Failed to fetch'));

/** Stands in for the API. `answers` holds what each "METHOD /path" returns; tests change them. */
export function fakeApi(answers: Record<string, Answer>) {
	const calls: { route: string; body: unknown; init: RequestInit }[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit) => {
			const route = `${init.method} ${url}`;
			calls.push({ route, body: init.body && JSON.parse(init.body as string), init });
			const answer = answers[route];
			if (!answer) throw new Error(`The test has no answer for ${route}`);
			const response = await (typeof answer === 'function' ? answer() : answer);
			// Like a real fetch, which fails when it's aborted, even after the headers came in.
			init.signal?.throwIfAborted();
			return response.clone();
		})
	);
	return {
		answers,
		calls,
		count: (route: string) => calls.filter((call) => call.route === route).length
	};
}

export const account = (role: string) => ({
	id: 'u1',
	name: 'Ana Cruz',
	email: 'ana@lgu.gov.ph',
	lgu: 'Cebu City',
	role
});

/** A report as the API sends it. */
export const reportJson = (id: string, extra: Partial<ReportJson> = {}): ReportJson => ({
	id,
	title: 'Deep pothole',
	category: 'road',
	street: 'Rizal St',
	area: 'Poblacion',
	danger: false,
	description: '',
	latitude: 10.3157,
	longitude: 123.8854,
	accuracy: 5,
	createdAt: '2026-11-27T01:00:00.000Z',
	status: 'received',
	statusNote: null,
	verifiedAt: null,
	resolvedAt: null,
	severity: null,
	reportCount: 1,
	mergedInto: null,
	mergeScore: null,
	mergedByName: null,
	recurrenceOf: null,
	notDuplicateOf: [],
	imageScores: {},
	confirmStillThere: 0,
	confirmFixed: 0,
	fixReviewedCount: 0,
	analysisStatus: null,
	analysisError: null,
	analysisUpdatedAt: null,
	...extra
});
