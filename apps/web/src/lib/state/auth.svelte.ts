import { api, ApiError, type ApiOptions } from '#lib/api.ts';
import { poll } from '#lib/poll.ts';

const NOT_STAFF =
	'This account isn’t set up as LGU staff. Ask an administrator to grant staff access.';
const SESSION_ENDED = 'Your session has ended. Sign in again.';
const NO_COOKIE =
	'Your browser didn’t keep the sign-in. Allow cookies for this site, then try again.';

/** Codes from Better Auth, which the API uses for accounts. */
const messages: Record<string, string> = {
	INVALID_EMAIL: 'Enter a valid email address.',
	INVALID_EMAIL_OR_PASSWORD: 'Email or password is incorrect.'
};

/** What to tell staff when signing in or out failed. */
export function authErrorMessage(error: unknown): string {
	if (error instanceof ApiError) {
		if (messages[error.code]) return messages[error.code];
		if (error.status === 429) return 'Too many attempts. Wait a few minutes and try again.';
		// Nothing was refused: the API couldn't be reached, and the client says why.
		if (error.status === 0) return error.message;
	} else if (error instanceof Error && [NOT_STAFF, NO_COOKIE].includes(error.message)) {
		return error.message;
	}
	return 'Something went wrong. Please try again.';
}

/** GET /api/me. The role is changed with `pnpm set-role` in apps/api. */
interface Account {
	id: string;
	name: string;
	email: string;
	role: 'resident' | 'staff' | 'admin';
}

const isStaff = (account: Account) => account.role === 'staff' || account.role === 'admin';

/** Where a page that starts over leaves what the next one should say. */
const RELOAD_MESSAGE = 'ayos.reload-message';

/** What the page before this one left to say, once. */
export function takeReloadMessage() {
	const message = sessionStorage.getItem(RELOAD_MESSAGE);
	sessionStorage.removeItem(RELOAD_MESSAGE);
	return message;
}

/** How long to wait before asking again who is signed in, when the API can't be reached. */
const RETRY_MS = 5_000;

/** Staff session, kept in a cookie that scripts can't read, so the API is asked who's signed in. */
class StaffAuth {
	/** Null while signed out. Never a resident: they're signed out again. */
	user = $state<Account | null>(null);
	/** False until the API has said whether there's a saved session. */
	ready = $state(false);
	/** Why that is taking long, or null. */
	waiting = $state<string | null>(null);
	/** Why the person was sent back to the sign-in page, or null if they chose to sign out. */
	notice = $state<string | null>(null);

	signedIn = $derived(this.user !== null);
	/** LGU admin: may edit priority weights. */
	isAdmin = $derived(this.user?.role === 'admin');
	displayName = $derived(this.user?.name || this.user?.email || 'Staff');

	#started = false;
	/** Goes up at every sign-in and sign-out, to tell answers to an earlier session's requests. */
	#session = 0;
	/** Who used this page last, and so who the filters, drafts and open issue in it belong to. */
	#lastId: string | null = null;

	init() {
		if (this.#started) return;
		this.#started = true;
		this.#restore();
	}

	async #restore() {
		const session = this.#session;
		try {
			const account = await api<Account>('/api/me');
			if (session === this.#session) await this.#enter(account);
		} catch (error) {
			// They signed in meanwhile.
			if (session !== this.#session) return;
			if (error instanceof ApiError && error.status === 401) this.#leave(null);
			else {
				console.warn('[auth] Could not check for a saved session:', error);
				this.waiting = 'Couldn’t reach the server. Check your connection. Trying again…';
				setTimeout(() => {
					if (session === this.#session) this.#restore();
				}, RETRY_MS);
			}
		}
	}

	/**
	 * Keeps asking who is signed in, until the returned function is called. Tabs share the cookie, so
	 * someone else can sign in from another one, and an administrator can change the person's role.
	 */
	watch() {
		const { stop } = poll(
			(signal) => this.request<Account>('/api/me', { signal }),
			(account) => this.#enter(account),
			// request() handles a session that ended, and the reports say when the API can't be reached.
			() => {}
		);
		return stop;
	}

	async signIn(email: string, password: string) {
		this.notice = null;
		await api('/api/auth/sign-in/email', {
			method: 'POST',
			body: { email: email.trim(), password }
		});
		// Asked rather than read from the answer above, to be sure that the browser sends the cookie.
		const account = await api<Account>('/api/me').catch((error) => {
			throw error instanceof ApiError && error.status === 401 ? new Error(NO_COOKIE) : error;
		});
		await this.#enter(account);
		if (!isStaff(account)) throw new Error(NOT_STAFF);
	}

	/** Throws if it didn't work: the cookie is still there then, so they are still signed in. */
	async signOut() {
		await api('/api/auth/sign-out', { method: 'POST' });
		this.#leave(null);
	}

	/**
	 * Calls the API as the signed-in staff member. If it answers that the session ended, or that
	 * they aren't staff any more, they go back to the sign-in page, which says why.
	 *
	 * Changes say who that is, so the API can refuse them if someone else signed in from another tab
	 * and watch() hasn't noticed yet. Reads don't: the browser would have to ask the API's permission
	 * for the header before each of them.
	 */
	async request<T>(path: string, options: ApiOptions = {}): Promise<T> {
		const session = this.#session;
		const isChange = (options.method ?? 'GET') !== 'GET';
		const headers = isChange ? { 'x-expected-user': this.user?.id ?? '' } : undefined;
		try {
			return await api<T>(path, { ...options, headers });
		} catch (error) {
			if (error instanceof ApiError && session === this.#session) {
				if (error.status === 401) this.#leave(SESSION_ENDED);
				else if (error.code === 'FORBIDDEN' || error.code === 'OTHER_USER') {
					// Their role changed, or it takes an admin, or someone else is signed in now.
					const account = await api<Account>('/api/me').catch(() => null);
					if (account && session === this.#session)
						await this.#enter(account, error.code === 'OTHER_USER' ? error.message : undefined);
				}
			}
			throw error;
		}
	}

	/** `lost` is what to say about a change that wasn't saved because someone else signed in. */
	async #enter(account: Account, lost?: string) {
		if (isStaff(account)) {
			// Starting over is the simplest way to leave nothing of the other person's behind.
			if (this.#lastId && this.#lastId !== account.id) {
				if (lost) sessionStorage.setItem(RELOAD_MESSAGE, lost);
				return location.reload();
			}
			this.#lastId = account.id;
			if (!this.user) this.#session += 1;
			this.user = account;
			this.ready = true;
			this.waiting = null;
			return;
		}
		this.#leave(NOT_STAFF);
		await api('/api/auth/sign-out', { method: 'POST' }).catch(() => {});
	}

	#leave(notice: string | null) {
		this.#session += 1;
		this.user = null;
		this.notice = notice;
		this.ready = true;
		this.waiting = null;
	}
}

export const staff = new StaffAuth();
