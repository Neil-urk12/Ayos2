// The Priority weights page: its form, what's saved from it, and what admins are told.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POLL_MS } from '#lib/poll.ts';
import {
	account,
	fakeApi,
	fakeReload,
	fakeTab,
	forbidden,
	json,
	reportJson,
	signedOut,
	unreachable
} from '#lib/testing/browser.ts';
import { DEFAULT_SETTINGS, type SavedSettings } from './settings.svelte.ts';

vi.mock('$app/env/public', () => ({ PUBLIC_API_URL: '' }));

const GET = 'GET /api/settings';
const PUT = 'PUT /api/settings';
const ME = 'GET /api/me';

/** Nothing here is a default, and the sliders don't stop at these weights. */
const SAVED: SavedSettings = {
	weights: { severity: 0.33, safety: 0.32, age: 0.16, reports: 0.19 },
	criticalThreshold: 70,
	duplicates: {
		radiusMeters: 40,
		windowDays: 20,
		threshold: 0.7,
		distanceWeight: 0.55,
		timeWeight: 0.45,
		imageWeight: 0.35
	},
	updatedAt: '2026-11-01T00:00:00.000Z'
};
/** What a colleague saves, also of what the page doesn't show. */
const THEIRS = {
	...SAVED,
	criticalThreshold: 60,
	duplicates: { ...SAVED.duplicates, distanceWeight: 0.5, timeWeight: 0.5, imageWeight: 0.1 }
};

const DONE = 'Saved the priority weights.';
const CONFLICT = 'Couldn’t save the priority weights: someone else saved newer settings meanwhile.';
const LOST =
	'Tried to save the priority weights, but the server didn’t answer, so it may or may not have been saved. Try again if the Priority weights page has unsaved changes or still shows the old values.';

let staff: (typeof import('./auth.svelte.ts'))['staff'];
let settings: (typeof import('./settings.svelte.ts'))['settings'];
let queue: (typeof import('./queue.svelte.ts'))['queue'];
let weights: (typeof import('./weights.svelte.ts'))['weights'];
let api: ReturnType<typeof fakeApi>;
let stop: () => void;

/** What's in the API's database. */
let stored: SavedSettings;
let saves: number;
const store = (values: SavedSettings) => {
	saves += 1;
	stored = { ...values, updatedAt: new Date(Date.UTC(2026, 11, saves)).toISOString() };
	return json(stored);
};
/** The API's rule: nothing is saved over settings that the caller hasn't loaded. */
const save = () => {
	const sent = api.calls.at(-1)!.body as SavedSettings;
	if (sent.updatedAt === stored.updatedAt) return store(sent);
	return json({ code: 'CHANGED', message: 'The settings were changed meanwhile.' }, 409);
};
const sent = () => api.calls.filter((call) => call.route === PUT);

/** Holds an answer back. `arrive` lets it through, as it was when the API made it. */
function hold(route: string, answer: () => Response | Promise<Response>) {
	const { promise, resolve } = Promise.withResolvers<void>();
	const before = api.answers[route];
	api.answers[route] = async () => {
		const response = answer();
		api.answers[route] = before;
		await promise;
		return response;
	};
	return () => {
		resolve();
		return settle();
	};
}

let seen: unknown[] = [];
/** What the page does: it calls sync when it opens, and when one of these changes. */
function openPage() {
	seen = [settings.current, staff.isAdmin];
	weights.sync();
}
function closePage() {
	seen = [];
	weights.close();
}
async function settle(ms = 0) {
	await vi.advanceTimersByTimeAsync(ms);
	if (seen.length && (seen[0] !== settings.current || seen[1] !== staff.isAdmin)) openPage();
}
const nextPoll = () => settle(POLL_MS);

async function start(role = 'admin') {
	api.answers[ME] = json(account(role));
	await staff.signIn('ana@lgu.gov.ph', 'secret');
	stop = settings.start();
	await settle();
	openPage();
}

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.resetModules();
	({ staff } = await import('./auth.svelte.ts'));
	({ settings } = await import('./settings.svelte.ts'));
	({ queue } = await import('./queue.svelte.ts'));
	({ weights } = await import('./weights.svelte.ts'));
	fakeTab();
	fakeReload();
	stored = SAVED;
	saves = 0;
	api = fakeApi({
		'POST /api/auth/sign-in/email': json({}),
		[GET]: () => json(stored),
		[PUT]: save
	});
	await start();
});
afterEach(() => {
	stop();
	expect(weights.saving).toBe(false);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const form = () => [
	...weights.factors.map((f) => f.weight),
	weights.criticalThreshold,
	weights.duplicateScoreThreshold,
	weights.clusterRadiusMeters,
	weights.recurrenceWindowDays
];
const state = () => ({
	cutoff: weights.criticalThreshold,
	edited: weights.edited,
	outdated: weights.outdated
});
const clean = (cutoff: number) => ({ cutoff, edited: false, outdated: false });
const unsaved = (cutoff: number) => ({ cutoff, edited: true, outdated: false });

describe('the weights form', () => {
	it('shows what’s saved, without counting that as an edit, and follows it', async () => {
		expect(form()).toEqual([0.33, 0.32, 0.16, 0.19, 70, 0.7, 40, 20]);
		expect([state(), weights.canSave]).toEqual([clean(70), false]);
		store(THEIRS);
		await nextPoll();
		expect(state()).toEqual(clean(60));
	});

	it.each([
		['a weight', () => (weights.factors[0].weight = 0.5)],
		['the cutoff', () => (weights.criticalThreshold = 90)],
		['the match score', () => (weights.duplicateScoreThreshold = 0.9)],
		['the radius', () => (weights.clusterRadiusMeters = 50)],
		['the window', () => (weights.recurrenceWindowDays = 60)],
		['everything, with Reset defaults', () => weights.resetDefaults()]
	])('keeps an unsaved change to %s, and says when there are newer settings', async (_, edit) => {
		edit();
		const edited = form();
		expect([weights.edited, weights.outdated]).toEqual([true, false]);
		store(THEIRS);
		await nextPoll();
		expect(form()).toEqual(edited);
		expect([weights.edited, weights.outdated]).toEqual([true, true]);
		weights.showSaved();
		expect(state()).toEqual(clean(60));
	});

	it('drops unsaved changes when the page closes', () => {
		weights.criticalThreshold = 90;
		closePage();
		openPage();
		expect(state()).toEqual(clean(70));
	});

	it('fills in the defaults it shows, which then still have to be saved', async () => {
		weights.resetDefaults();
		expect(queue.feedback).toMatch('They aren’t used until you save them.');
		expect(sent()).toEqual([]);
		await weights.saveChanges();
		expect(sent()[0].body).toEqual({
			weights: { severity: 0.35, safety: 0.3, age: 0.15, reports: 0.2 },
			criticalThreshold: 80,
			duplicates: { ...SAVED.duplicates, radiusMeters: 30, windowDays: 30, threshold: 0.75 },
			updatedAt: SAVED.updatedAt
		});
		weights.resetDefaults();
		expect(queue.feedback).toBe('The saved values are the default ones already.');

		// The form was filled from the defaults, but they aren't what's saved now.
		weights.criticalThreshold = 90;
		store(THEIRS);
		await nextPoll();
		weights.resetDefaults();
		expect(queue.feedback).toMatch('They aren’t used until you save them.');
		// And the other way around.
		store({ ...SAVED, ...DEFAULT_SETTINGS });
		await nextPoll();
		weights.resetDefaults();
		expect(queue.feedback).toBe('The saved values are the default ones already.');
	});

	it('doesn’t fill in the defaults during a save, which would seem to save them', async () => {
		weights.criticalThreshold = 90;
		const arrive = hold(PUT, save);
		const saving = weights.saveChanges();
		weights.resetDefaults();
		await arrive();
		await saving;
		expect([state(), queue.feedback]).toEqual([clean(90), DONE]);
	});
});

describe('saving the weights', () => {
	it('sends every field as who’s signed in, and uses the new settings at once', async () => {
		const { reports, toReportDoc } = await import('./reports.svelte.ts');
		reports.docs = [toReportDoc(reportJson('A', { severity: 5 }))];
		const score = queue.items[0].score;
		weights.factors[0].weight = 0.65;
		weights.factors[1].weight = 0;
		weights.criticalThreshold = 90;
		await weights.saveChanges();
		expect(sent()).toHaveLength(1);
		expect(sent()[0].init.headers).toMatchObject({ 'x-expected-user': 'u1' });
		const weightsNow = { ...SAVED.weights, severity: 0.65, safety: 0 };
		expect(sent()[0].body).toEqual({ ...SAVED, weights: weightsNow, criticalThreshold: 90 });
		expect(settings.current).toEqual(stored);
		expect(queue.items[0].score).toBeGreaterThan(score);
		expect([state(), queue.feedback]).toEqual([clean(90), DONE]);
	});

	it('works again after that, from the new settings', async () => {
		weights.criticalThreshold = 90;
		await weights.saveChanges();
		weights.criticalThreshold = 95;
		await weights.saveChanges();
		expect([state(), queue.feedback]).toEqual([clean(95), DONE]);
		expect(stored.criticalThreshold).toBe(95);
	});

	it('works when nobody had saved any settings yet', async () => {
		stored = { ...SAVED, updatedAt: null };
		await nextPoll();
		weights.criticalThreshold = 90;
		await weights.saveChanges();
		expect(sent()[0].body).toMatchObject({ updatedAt: null });
		expect([state(), queue.feedback]).toEqual([clean(90), DONE]);
	});

	it('happens once, however often they press the button', async () => {
		weights.criticalThreshold = 90;
		const arrive = hold(PUT, save);
		const saving = [weights.saveChanges(), weights.saveChanges()];
		expect([weights.saving, weights.canSave]).toEqual([true, false]);
		await arrive();
		await Promise.all(saving);
		// A slow second press, after the answer.
		await weights.saveChanges();
		expect(sent()).toHaveLength(1);
	});

	it.each([
		['out of range', () => (weights.criticalThreshold = 101), /^Values out of range/],
		['with a radius over 200', () => (weights.clusterRadiusMeters = 201), /^Values out of range/],
		['with a radius under 10', () => (weights.clusterRadiusMeters = 9), /^Values out of range/],
		['with a score over 0.99', () => (weights.duplicateScoreThreshold = 1), /^Values out of range/],
		['with a score under 0.5', () => (weights.duplicateScoreThreshold = 0.4), /^Values out of/],
		['emptied', () => (weights.clusterRadiusMeters = null!), /^Values out of range/],
		['not adding up to 1', () => (weights.factors[0].weight = 0.5), /^$/]
	])('sends nothing with values %s', async (_, edit, told) => {
		edit();
		await weights.saveChanges();
		expect(sent()).toEqual([]);
		expect(queue.feedback ?? '').toMatch(told);
	});

	it('keeps what they typed meanwhile as an edit that can be saved next', async () => {
		weights.criticalThreshold = 90;
		const arrive = hold(PUT, save);
		const saving = weights.saveChanges();
		weights.criticalThreshold = 95;
		await arrive();
		await saving;
		expect(settings.current.criticalThreshold).toBe(90);
		expect([state(), weights.canSave, queue.feedback]).toEqual([unsaved(95), true, DONE]);
		await weights.saveChanges();
		expect([state(), queue.feedback]).toEqual([clean(95), DONE]);
	});

	it('isn’t undone by a poll that was on its way before it', async () => {
		const seenCutoffs = new Set<number>();
		weights.criticalThreshold = 90;
		const arrive = hold(GET, () => json(stored));
		await nextPoll();
		await weights.saveChanges();
		seenCutoffs.add(settings.current.criticalThreshold);
		await arrive();
		seenCutoffs.add(settings.current.criticalThreshold);
		await nextPoll();
		seenCutoffs.add(settings.current.criticalThreshold);
		expect([...seenCutoffs]).toEqual([90]);
		expect(state()).toEqual(clean(90));
	});

	it('is no conflict when a poll has the new settings before the answer', async () => {
		weights.criticalThreshold = 90;
		const arrive = hold(PUT, save);
		const saving = weights.saveChanges();
		// They're still typing.
		weights.criticalThreshold = 95;
		await nextPoll();
		expect(settings.current.criticalThreshold).toBe(90);
		expect(state()).toEqual(unsaved(95));
		await arrive();
		await saving;
		expect([state(), queue.feedback]).toEqual([unsaved(95), DONE]);
	});

	it('doesn’t hide what a colleague saved after it, if a poll had that before the answer', async () => {
		weights.criticalThreshold = 90;
		const arrive = hold(PUT, save);
		const saving = weights.saveChanges();
		store(THEIRS);
		await nextPoll();
		await arrive();
		await saving;
		expect(settings.current.criticalThreshold).toBe(60);
		expect([state(), queue.feedback]).toEqual([clean(60), DONE]);
	});
});

describe('newer settings from a colleague', () => {
	it('aren’t overwritten, and can be shown in the form', async () => {
		weights.criticalThreshold = 90;
		store(THEIRS);
		await weights.saveChanges();
		expect(stored.criticalThreshold).toBe(60);
		expect(settings.current).toEqual(stored);
		expect(state()).toEqual({ cutoff: 90, edited: true, outdated: true });
		expect(queue.feedback).toBe(CONFLICT);
		// Trying again changes nothing.
		await weights.saveChanges();
		expect([stored.criticalThreshold, queue.feedback]).toEqual([60, CONFLICT]);

		weights.showSaved();
		expect(state()).toEqual(clean(60));
		weights.criticalThreshold = 90;
		await weights.saveChanges();
		// With their other changes, also those that the page doesn't show.
		expect(stored).toMatchObject({ criticalThreshold: 90, duplicates: THEIRS.duplicates });
		expect(queue.feedback).toBe(DONE);
	});

	it('aren’t overwritten by saving after a poll has brought them', async () => {
		weights.criticalThreshold = 90;
		store(THEIRS);
		await nextPoll();
		await weights.saveChanges();
		expect(sent()[0].body).toEqual({ ...SAVED, criticalThreshold: 90 });
		expect([stored.criticalThreshold, queue.feedback]).toEqual([60, CONFLICT]);
	});
});

describe('no answer to a save', () => {
	/** When the API saves it, the connection fails after that. A refusal does arrive. */
	const saveUnheard = () => {
		const response = save();
		return response.ok ? unreachable() : response;
	};

	it('says that it may have been saved, and then that it was', async () => {
		weights.criticalThreshold = 90;
		api.answers[PUT] = saveUnheard;
		const arrive = hold(GET, () => json(stored));
		await weights.saveChanges();
		expect([state(), queue.feedback]).toEqual([unsaved(90), LOST]);
		await arrive();
		expect(queue.feedback).toBe('The priority weights were saved after all.');
		expect(state()).toEqual(clean(90));
	});

	it('keeps the edits when it wasn’t saved', async () => {
		weights.criticalThreshold = 90;
		api.answers[PUT] = unreachable;
		await weights.saveChanges();
		await nextPoll();
		expect([state(), queue.feedback]).toEqual([unsaved(90), LOST]);
		api.answers[PUT] = save;
		await weights.saveChanges();
		expect([state(), queue.feedback]).toEqual([clean(90), DONE]);
	});

	it.each([
		['the connection', unreachable],
		['the API', () => json({ code: 'X', message: 'No.' }, 500)]
	])('because %s failed is no conflict with what they changed since', async (_, fail) => {
		weights.criticalThreshold = 90;
		api.answers[PUT] = () => {
			save();
			return fail();
		};
		const saving = weights.saveChanges();
		weights.criticalThreshold = 95;
		await saving;
		await settle();
		expect(state()).toEqual(unsaved(95));
		expect(queue.feedback).toMatch('were saved after all, but not what you changed since.');
		api.answers[PUT] = save;
		await weights.saveChanges();
		expect([state(), queue.feedback]).toEqual([clean(95), DONE]);
	});

	it.each([
		['the same', 90, 1],
		['something else', 95, 2]
	])('is no conflict when they save %s before the page has loaded that', async (_, next, count) => {
		weights.criticalThreshold = 90;
		api.answers[PUT] = saveUnheard;
		api.answers[GET] = unreachable;
		await weights.saveChanges();
		await settle();
		// The connection is back.
		api.answers[PUT] = save;
		api.answers[GET] = () => json(stored);
		weights.criticalThreshold = next;
		await weights.saveChanges();
		expect([state(), queue.feedback]).toEqual([clean(next), DONE]);
		expect([stored.criticalThreshold, saves]).toEqual([next, count]);
	});

	it('to a second save either says so, and then that it was saved', async () => {
		weights.criticalThreshold = 90;
		api.answers[PUT] = saveUnheard;
		api.answers[GET] = unreachable;
		await weights.saveChanges();
		await settle();
		api.answers[GET] = () => json(stored);
		weights.criticalThreshold = 95;
		await weights.saveChanges();
		expect([state(), queue.feedback]).toEqual([unsaved(95), LOST]);
		await settle();
		expect([state(), queue.feedback]).toEqual([
			clean(95),
			'The priority weights were saved after all.'
		]);
	});

	it.each([
		['something else', THEIRS],
		['the same, except for what the page doesn’t show', { ...THEIRS, criticalThreshold: 90 }]
	])('is a conflict when a colleague has saved %s on top of it', async (_, theirs) => {
		weights.criticalThreshold = 90;
		api.answers[PUT] = saveUnheard;
		api.answers[GET] = unreachable;
		await weights.saveChanges();
		store(theirs);
		api.answers[PUT] = save;
		api.answers[GET] = () => json(stored);
		await weights.saveChanges();
		expect([stored.duplicates, queue.feedback]).toEqual([THEIRS.duplicates, CONFLICT]);
		expect(state()).toEqual({ cutoff: 90, edited: true, outdated: true });
	});
});

describe('a save that’s refused', () => {
	it.each([
		[400, 'Enter a number from 50 to 100.', 'Couldn’t save the priority weights: Enter a'],
		[429, 'Too many requests.', 'Couldn’t save the priority weights: Too many requests.'],
		[500, 'Something went wrong.', 'but something went wrong on the server, so it may or may']
	])('with %i says why and keeps the edits', async (status, message, told) => {
		weights.criticalThreshold = 90;
		api.answers[PUT] = json({ code: 'X', message }, status);
		await weights.saveChanges();
		await settle();
		expect(queue.feedback).toMatch(told);
		expect([state(), weights.canSave]).toEqual([unsaved(90), true]);
	});

	it.each([
		['by the API', () => (api.answers[PUT] = json({ code: 'X', message: 'No.' }, 429))],
		['for a conflict', () => store(THEIRS)]
	])('%s isn’t taken for saved when a colleague saves the same', async (_, refuse) => {
		weights.criticalThreshold = 90;
		refuse();
		await weights.saveChanges();
		await settle();
		const told = queue.feedback;
		store({ ...SAVED, criticalThreshold: 90 });
		await nextPoll();
		expect(state()).toEqual({ cutoff: 90, edited: true, outdated: true });
		expect(queue.feedback).toBe(told);
		api.answers[PUT] = save;
		weights.criticalThreshold = 95;
		await weights.saveChanges();
		expect([stored.criticalThreshold, queue.feedback]).toEqual([90, CONFLICT]);
	});

	it('because their session ended says so, and nothing is kept', async () => {
		weights.criticalThreshold = 90;
		api.answers[PUT] = signedOut();
		await weights.saveChanges();
		closePage();
		expect(queue.feedback).toBe('Couldn’t save the priority weights: your session had ended.');
		await start();
		expect(state()).toEqual(clean(70));
	});

	it('because someone else signed in starts over, with the reason', async () => {
		weights.criticalThreshold = 90;
		const message = 'Someone else signed in from this browser, so nothing was changed.';
		api.answers[PUT] = json({ code: 'OTHER_USER', message }, 409);
		api.answers[ME] = json({ ...account('admin'), id: 'u2' });
		await weights.saveChanges();
		expect(location.reload).toHaveBeenCalledOnce();
		expect(sessionStorage.getItem('ayos.reload-message')).toBe(message);
	});

	it('because they aren’t an admin any more shows what’s saved instead', async () => {
		weights.criticalThreshold = 90;
		api.answers[PUT] = forbidden();
		api.answers[ME] = json(account('staff'));
		await weights.saveChanges();
		await settle();
		expect([state(), weights.editable]).toEqual([clean(70), false]);
		expect(queue.feedback).toBe(
			'Your unsaved changes to the priority weights were removed: you’re no longer an administrator.'
		);
	});
});

describe('who may save the weights', () => {
	it('isn’t staff, who only see them', async () => {
		stop();
		closePage();
		await start('staff');
		expect(form()).toEqual([0.33, 0.32, 0.16, 0.19, 70, 0.7, 40, 20]);
		weights.resetDefaults();
		expect([state(), weights.editable, queue.feedback]).toEqual([clean(70), false, null]);
		weights.criticalThreshold = 90;
		await weights.saveChanges();
		expect(sent()).toEqual([]);
	});

	it('can change while the page is open', async () => {
		const stopWatching = staff.watch();
		await settle();
		weights.criticalThreshold = 90;
		api.answers[ME] = json(account('staff'));
		await nextPoll();
		expect([state(), weights.editable]).toEqual([clean(70), false]);
		expect(queue.feedback).toMatch('were removed: you’re no longer an administrator.');
		api.answers[ME] = json(account('admin'));
		await nextPoll();
		expect(weights.editable).toBe(true);
		stopWatching();
	});

	it('can change during a save, which still counts', async () => {
		const stopWatching = staff.watch();
		await settle();
		weights.criticalThreshold = 90;
		const arrive = hold(PUT, save);
		const saving = weights.saveChanges();
		api.answers[ME] = json(account('staff'));
		await nextPoll();
		expect([weights.editable, state(), queue.feedback]).toEqual([false, unsaved(90), null]);
		await arrive();
		await saving;
		expect([state(), queue.feedback]).toEqual([clean(90), DONE]);
		stopWatching();
	});

	it('is nobody until the settings have loaded, as the form only has the defaults', async () => {
		stop();
		closePage();
		settings.loaded = false;
		api.answers[GET] = unreachable;
		await start();
		weights.criticalThreshold = 90;
		await weights.saveChanges();
		expect([weights.editable, sent()]).toEqual([false, []]);
	});
});

describe('leaving the page during a save', () => {
	it('still says how it went, along with what else they did', async () => {
		weights.criticalThreshold = 90;
		const arrive = hold(PUT, save);
		const saving = weights.saveChanges();
		closePage();
		queue.tell('Skipped R1 for now.');
		await arrive();
		await saving;
		expect(queue.feedback?.split('\n')).toEqual(['Skipped R1 for now.', DONE]);
		expect(settings.current.criticalThreshold).toBe(90);
		openPage();
		expect(state()).toEqual(clean(90));
	});

	it('forgets the edits if it didn’t work', async () => {
		weights.criticalThreshold = 90;
		const arrive = hold(PUT, unreachable);
		const saving = weights.saveChanges();
		closePage();
		await arrive();
		await saving;
		expect(queue.feedback).toBe(LOST);
		openPage();
		expect(state()).toEqual(clean(70));
	});

	it('shows what’s being saved when they’re back before the answer', async () => {
		weights.criticalThreshold = 90;
		const arrive = hold(PUT, unreachable);
		const saving = weights.saveChanges();
		closePage();
		openPage();
		expect(state()).toEqual(unsaved(90));
		await arrive();
		await saving;
		expect(state()).toEqual(unsaved(90));
	});

	it('leaves the settings alone when they signed out', async () => {
		weights.criticalThreshold = 90;
		const arrive = hold(PUT, save);
		const saving = weights.saveChanges();
		api.answers['POST /api/auth/sign-out'] = json({});
		await staff.signOut();
		closePage();
		stop();
		const asked = api.count(GET);
		await arrive();
		await saving;
		expect(api.count(GET)).toBe(asked);
	});
});
