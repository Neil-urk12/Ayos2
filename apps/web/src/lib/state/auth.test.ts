import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POLL_MS } from '#lib/poll.ts';
import {
	account,
	fakeApi,
	fakeReload,
	fakeTab,
	forbidden,
	json,
	signedOut,
	unreachable
} from '#lib/testing/browser.ts';

vi.mock('$app/env/public', () => ({ PUBLIC_API_URL: '' }));

const NOT_STAFF =
	'This account isn’t set up as LGU staff. Ask an administrator to grant staff access.';

const SIGN_IN = 'POST /api/auth/sign-in/email';
const SIGN_OUT = 'POST /api/auth/sign-out';
const ME = 'GET /api/me';

let auth: typeof import('./auth.svelte.ts');
let staff: (typeof auth)['staff'];
let api: ReturnType<typeof fakeApi>;

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	// The page's own state, new for every test, as after a reload.
	vi.resetModules();
	auth = await import('./auth.svelte.ts');
	staff = auth.staff;
	api = fakeApi({
		[SIGN_IN]: json({ user: {} }),
		[SIGN_OUT]: json({ success: true }),
		[ME]: json(account('staff'))
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
/** The message the sign-in page shows. */
const signIn = () =>
	staff.signIn(' ana@lgu.gov.ph ', 'secret').then(() => null, auth.authErrorMessage);

describe('signing in', () => {
	it.each([
		['staff', false],
		['admin', true]
	])('lets %s in', async (role, isAdmin) => {
		api.answers[ME] = json(account(role));
		expect(await signIn()).toBeNull();
		expect(api.calls[0].body).toEqual({ email: 'ana@lgu.gov.ph', password: 'secret' });
		expect([staff.signedIn, staff.ready, staff.isAdmin]).toEqual([true, true, isAdmin]);
		expect(staff.displayName).toBe('Ana Cruz');
	});

	it('refuses residents, and signs them out', async () => {
		api.answers[ME] = json(account('resident'));
		expect(await signIn()).toBe(NOT_STAFF);
		expect(staff.signedIn).toBe(false);
		expect(api.count(SIGN_OUT)).toBe(1);
	});

	it.each([
		[json({ code: 'INVALID_EMAIL', message: '-' }, 400), 'Enter a valid email address.'],
		[
			json({ code: 'INVALID_EMAIL_OR_PASSWORD', message: '-' }, 401),
			'Email or password is incorrect.'
		],
		[json({ message: '-' }, 429), 'Too many attempts. Wait a few minutes and try again.'],
		[json({ code: 'INTERNAL', message: '-' }, 500), 'Something went wrong. Please try again.'],
		[unreachable, 'Couldn’t reach the server. Check your connection and try again.']
	])('explains a refusal (%#)', async (answer, message) => {
		api.answers[SIGN_IN] = answer;
		expect(await signIn()).toBe(message);
		expect(staff.signedIn).toBe(false);
	});

	it('says so when the browser doesn’t keep the cookie', async () => {
		api.answers[ME] = signedOut();
		expect(await signIn()).toMatch('Your browser didn’t keep the sign-in.');
	});
});

describe('a saved session', () => {
	it('is restored', async () => {
		staff.init();
		expect(staff.ready).toBe(false);
		await settle();
		expect([staff.ready, staff.signedIn]).toEqual([true, true]);
	});

	it('without one, goes to sign-in without a message', async () => {
		api.answers[ME] = signedOut();
		staff.init();
		await settle();
		expect([staff.ready, staff.signedIn, staff.notice]).toEqual([true, false, null]);
	});

	it('of someone who isn’t staff any more is ended, and says why', async () => {
		api.answers[ME] = json(account('resident'));
		staff.init();
		await settle();
		expect([staff.ready, staff.signedIn, staff.notice]).toEqual([true, false, NOT_STAFF]);
		expect(api.count(SIGN_OUT)).toBe(1);
	});

	it('is asked about again until the API answers', async () => {
		api.answers[ME] = unreachable;
		staff.init();
		await settle();
		expect(staff.ready).toBe(false);
		expect(staff.waiting).toMatch('Couldn’t reach the server.');
		api.answers[ME] = json(account('staff'));
		await vi.advanceTimersByTimeAsync(5_000);
		expect([staff.ready, staff.signedIn, staff.waiting]).toEqual([true, true, null]);
	});

	it('isn’t asked about any more once they signed in', async () => {
		api.answers[ME] = unreachable;
		staff.init();
		await settle();
		api.answers[ME] = json(account('staff'));
		await signIn();
		const asked = api.count(ME);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(api.count(ME)).toBe(asked);
	});

	it('doesn’t sign them out when the first answer comes after they signed in', async () => {
		const late = Promise.withResolvers<Response>();
		api.answers[ME] = late.promise;
		staff.init();
		api.answers[ME] = json(account('staff'));
		await signIn();
		late.resolve(signedOut());
		await settle();
		expect(staff.signedIn).toBe(true);
	});
});

describe('who is signed in', () => {
	const ben = () => json({ ...account('staff'), id: 'u2', name: 'Ben Reyes' });
	let reload: ReturnType<typeof fakeReload>;
	let stop: () => void;
	beforeEach(async () => {
		reload = fakeReload();
		fakeTab();
		await signIn();
		stop = staff.watch();
	});
	afterEach(() => stop());

	it('follows a change of role', async () => {
		api.answers[ME] = json(account('admin'));
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(staff.isAdmin).toBe(true);
		api.answers[ME] = json(account('staff'));
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect([staff.signedIn, staff.isAdmin]).toEqual([true, false]);
		expect(reload).not.toHaveBeenCalled();
	});

	it('starts over when someone else signed in from another tab', async () => {
		api.answers[ME] = ben();
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(reload).toHaveBeenCalledOnce();
		// There’s no change to tell them about.
		expect(auth.takeReloadMessage()).toBeNull();
	});

	it('starts over when someone else signs in here, but not for the same person', async () => {
		stop();
		await staff.signOut();
		await signIn();
		expect(reload).not.toHaveBeenCalled();
		await staff.signOut();
		api.answers[ME] = ben();
		await signIn();
		expect(reload).toHaveBeenCalledOnce();
	});
});

describe('signing out', () => {
	it('ends the session without a message', async () => {
		await signIn();
		await staff.signOut();
		expect([staff.signedIn, staff.notice]).toEqual([false, null]);
	});

	it('stays signed in if the API couldn’t end the session', async () => {
		await signIn();
		api.answers[SIGN_OUT] = unreachable;
		await expect(staff.signOut()).rejects.toThrow('Couldn’t reach the server.');
		expect(staff.signedIn).toBe(true);
	});
});

describe('while the page is open', () => {
	const load = () => staff.request('/api/x').catch((error: Error) => error.message);
	beforeEach(signIn);

	it('goes back to sign-in when the session ends', async () => {
		api.answers['GET /api/x'] = signedOut();
		expect(await load()).toBe('Sign in first.');
		expect([staff.signedIn, staff.notice]).toEqual([
			false,
			'Your session has ended. Sign in again.'
		]);
		await signIn();
		expect([staff.signedIn, staff.notice]).toEqual([true, null]);
	});

	it('goes back to sign-in when they stop being staff', async () => {
		api.answers['GET /api/x'] = forbidden();
		api.answers[ME] = json(account('resident'));
		await load();
		expect([staff.signedIn, staff.notice]).toEqual([false, NOT_STAFF]);
		expect(api.count(SIGN_OUT)).toBe(1);
	});

	it('stays when something only takes an admin, and notices they aren’t one', async () => {
		api.answers[ME] = json(account('admin'));
		await signIn();
		expect(staff.isAdmin).toBe(true);
		api.answers['GET /api/x'] = forbidden();
		api.answers[ME] = json(account('staff'));
		await load();
		expect([staff.signedIn, staff.isAdmin]).toEqual([true, false]);
	});

	it('tells the API who a change is by, but doesn’t say so when reading', async () => {
		api.answers['GET /api/x'] = json({});
		api.answers['POST /api/x'] = json({});
		await load();
		expect(api.calls.at(-1)!.init.headers).toBeUndefined();
		await staff.request('/api/x', { method: 'POST' });
		expect(api.calls.at(-1)!.init.headers).toEqual({ 'x-expected-user': 'u1' });
		await staff.request('/api/x', { method: 'POST', body: {} });
		expect(api.calls.at(-1)!.init.headers).toEqual({
			'content-type': 'application/json',
			'x-expected-user': 'u1'
		});
	});

	it('starts over when a change is refused because someone else signed in, and says so', async () => {
		const reload = fakeReload();
		api.answers['POST /api/x'] = json({ code: 'OTHER_USER', message: 'Someone else.' }, 409);
		api.answers[ME] = json({ ...account('staff'), id: 'u2' });
		await expect(staff.request('/api/x', { method: 'POST' })).rejects.toThrow('Someone else.');
		expect(reload).toHaveBeenCalledOnce();
		expect(auth.takeReloadMessage()).toBe('Someone else.');
		expect(auth.takeReloadMessage()).toBeNull();
	});

	it('doesn’t sign them in again if they sign out while it asks who they are', async () => {
		api.answers['GET /api/x'] = forbidden();
		const asked = Promise.withResolvers<Response>();
		api.answers[ME] = asked.promise;
		const loading = load();
		await settle();
		await staff.signOut();
		asked.resolve(json(account('staff')));
		await loading;
		expect(staff.signedIn).toBe(false);
	});

	it('stays when the API is down', async () => {
		api.answers['GET /api/x'] = json({ code: 'INTERNAL', message: 'Oops.' }, 500);
		expect(await load()).toBe('Oops.');
		expect(staff.signedIn).toBe(true);
	});

	it('ignores a late refusal of an earlier session', async () => {
		const late = Promise.withResolvers<Response>();
		api.answers['GET /api/x'] = late.promise;
		const loading = load();
		await staff.signOut();
		await signIn();
		late.resolve(signedOut());
		await loading;
		expect([staff.signedIn, staff.notice]).toEqual([true, null]);
	});
});
