import { ApiError, call, type ApiOptions } from './api';

/** GET /api/me. The role is changed with `pnpm set-role` in apps/api. */
export type Account = {
  id: string;
  name: string;
  email: string;
  lgu: string;
  role: 'resident' | 'staff' | 'admin';
  createdAt: string;
};

export type SignUpInput = { name: string; email: string; lgu: string; password: string };

export type SessionState = {
  /** False until the saved session has been read from the phone. */
  ready: boolean;
  /** Null for guests, and while signed out. Never staff: they're signed out again. */
  user: Account | null;
  /** Browsing without an account. The API lets anyone read, so only this phone knows. */
  isGuest: boolean;
  /** Why the app signed the person out on its own, for the sign-in screen. */
  notice: string | null;
};

/** What's kept on the phone. */
type Saved = {
  user?: Account;
  /** Signs the person in. Not on the web, where a cookie does that. */
  token?: string;
  /** This phone's push token, once the API may have it, so that sign-out can take it back. */
  phone?: string;
  guest?: boolean;
};

export type SessionStorage = {
  load: () => Promise<string | null>;
  save: (value: string) => Promise<void>;
  clear: () => Promise<void>;
};

export const SESSION_ENDED = 'Your session has ended. Sign in again.';

/** LGU staff and admins use the web dashboard only; the app is for road users. */
const lguAccountMessages = {
  resident: null,
  staff:
    'This is a staff account. The mobile app is for road users only. Please access your staff account on the AYOS web dashboard.',
  admin:
    'This is an admin account. The mobile app is for road users only. Please access your admin account on the AYOS web dashboard.',
} as const;

/** Codes from Better Auth, which the API uses for accounts. */
const messages: Record<string, string> = {
  INVALID_EMAIL: 'Enter a valid email address.',
  // The same, from sign-up. The form's own check is simpler, so it lets some through.
  VALIDATION_ERROR: 'Enter a valid email address.',
  INVALID_EMAIL_OR_PASSWORD: 'Email or password is incorrect.',
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL:
    'An account with this email already exists. Sign in instead.',
  PASSWORD_TOO_SHORT: 'Use a password with at least 8 characters.',
  PASSWORD_TOO_LONG: 'Use a password with at most 128 characters.',
};

/** What to tell the person when signing in or up failed. */
export function authErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (messages[error.code]) return messages[error.code];
    if (error.status === 429) return 'Too many attempts. Wait a few minutes and try again.';
    // Written for the person: no answer, a name or city that isn't allowed, or a staff account.
    if (error.status === 0 || ['INVALID_PROFILE', 'LGU_ACCOUNT'].includes(error.code)) {
      return error.message;
    }
  }
  return 'Something went wrong. Please try again.';
}

/** For the requests that end a session, which nobody should have to wait long for. */
const END_TIMEOUT_MS = 5_000;

/**
 * Who's signed in, kept on the phone so that the app opens signed in without a connection. Only the
 * API's own answer that the session has ended signs someone out.
 */
export class Session {
  #storage: SessionStorage;
  #state: SessionState = { ready: false, user: null, isGuest: false, notice: null };
  #token?: string;
  #phone?: string;
  /** Goes up at every sign-in and sign-out, to tell answers to an earlier session's requests. */
  #visit = 0;
  #listeners = new Set<() => void>();
  #writing: Promise<void> = Promise.resolve();
  #ending: Promise<void> = Promise.resolve();

  constructor(storage: SessionStorage) {
    this.#storage = storage;
  }

  getState = () => this.#state;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** Reads the saved session, without waiting for the API, then checks it with the API. */
  async restore() {
    if (this.#state.ready) return;
    let saved: Saved = {};
    try {
      saved = JSON.parse((await this.#storage.load()) ?? '{}');
    } catch (error) {
      console.warn('[session] Could not read the saved session:', error);
    }
    this.#token = saved.token;
    this.#phone = saved.phone;
    this.#set({ ready: true, user: saved.user ?? null, isGuest: saved.guest ?? false });
    await this.check();
  }

  /**
   * Asks the API whether the session still works, and for changes to the account, such as becoming
   * staff. Without an answer, everything stays as it is.
   */
  async check() {
    if (!this.#state.user) return;
    const visit = this.#visit;
    const user = await this.request<Account>('/api/me').catch(() => null);
    if (!user || visit !== this.#visit) return;
    const refusal = lguAccountMessages[user.role];
    if (refusal) {
      // In a browser, the dashboard shares the cookie, so this can be someone else's session.
      if (user.id === this.#state.user.id) this.#end(this.#token, this.#phone);
      await this.#enter({}, refusal);
    } else {
      this.#set({ user });
      await this.#save();
    }
  }

  /** Throws an error for authErrorMessage() if it didn't work. */
  async signIn(email: string, password: string) {
    this.clearNotice();
    // In a browser, a late answer to the last sign-out would delete the new cookie. On a phone, a
    // late request could stop the notifications of the same person signing in again.
    await this.#ending;
    const { data, headers } = await call<{ user: Account }>('/api/auth/sign-in/email', {
      method: 'POST',
      body: { email: email.trim(), password },
    });
    const token = headers.get('set-auth-token') ?? undefined;
    const { id, name, lgu, role, createdAt } = data.user;
    const refusal = lguAccountMessages[role];
    if (refusal) {
      this.#end(token);
      throw new ApiError(403, 'LGU_ACCOUNT', refusal);
    }
    await this.#enter({
      user: { id, name, email: data.user.email, lgu, role, createdAt },
      token,
    });
  }

  signInAsGuest() {
    return this.#enter({ guest: true });
  }

  /** Makes an account. The person then signs in with the password they just chose. */
  async signUp({ name, email, lgu, password }: SignUpInput) {
    await this.#ending;
    const { headers } = await call('/api/auth/sign-up/email', {
      method: 'POST',
      body: { name: name.trim(), email: email.trim(), lgu: lgu.trim(), password },
    });
    // The API signs new accounts in.
    this.#end(headers.get('set-auth-token') ?? undefined);
  }

  /** Works offline too: the phone forgets the session whether or not the API can be told. */
  async signOut() {
    if (this.#state.user) this.#end(this.#token, this.#phone);
    await this.#enter({});
  }

  /** Sends the person's notifications to this phone. `phone` is its Expo push token. */
  async addPhone(phone: string) {
    this.#phone = phone;
    await this.#save();
    await this.request('/api/devices', { method: 'PUT', body: { token: phone } });
  }

  /** Calls the API as the signed-in person. If it says the session has ended, they're signed out. */
  async request<T>(path: string, options: ApiOptions = {}): Promise<T> {
    const visit = this.#visit;
    try {
      return (await call<T>(path, { ...options, token: this.#token })).data;
    } catch (error) {
      const ended = error instanceof ApiError && error.code === 'SIGNED_OUT';
      if (ended && this.#state.user && visit === this.#visit) await this.#enter({}, SESSION_ENDED);
      throw error;
    }
  }

  clearNotice = () => {
    if (this.#state.notice) this.#set({ notice: null });
  };

  /** Switches to someone else, a guest, or nobody. */
  #enter({ user, token, guest }: Saved, notice: string | null = null) {
    this.#visit += 1;
    this.#token = token;
    this.#phone = undefined;
    this.#set({ user: user ?? null, isGuest: guest ?? false, notice });
    return this.#save();
  }

  /**
   * Tells the API to end a session and to stop sending its notifications to this phone.
   * shortcut: offline, the phone keeps getting them until someone else signs in on it; remember the
   * sign-out and send it later if that matters. The session itself is of no use without its token.
   */
  #end(token?: string, phone?: string) {
    const send = (path: string, options: ApiOptions) =>
      call(path, { ...options, token, timeoutMs: END_TIMEOUT_MS }).catch((error) =>
        console.warn('[session] Could not end the session on the server:', error),
      );
    this.#ending = (async () => {
      // First, because it needs the session.
      if (phone) await send('/api/devices', { method: 'DELETE', body: { token: phone } });
      await send('/api/auth/sign-out', { method: 'POST' });
    })();
  }

  #set(changes: Partial<SessionState>) {
    this.#state = { ...this.#state, ...changes };
    for (const listener of this.#listeners) listener();
  }

  /** One write at a time, so that an older one can't finish last. */
  #save() {
    const { user, isGuest } = this.#state;
    const saved: Saved | null = user
      ? { user, token: this.#token, phone: this.#phone }
      : isGuest
        ? { guest: true }
        : null;
    this.#writing = this.#writing
      .then(() => (saved ? this.#storage.save(JSON.stringify(saved)) : this.#storage.clear()))
      .catch((error) => console.warn('[session] Could not save the session:', error));
    return this.#writing;
  }
}
