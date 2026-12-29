import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { authErrorMessage, Session, type Account } from './session';

const platform = vi.hoisted(() => ({ OS: 'android' }));
vi.mock('react-native', () => ({ Platform: platform }));

const ana: Account = {
  id: 'u1',
  name: 'Ana Cruz',
  email: 'ana@example.com',
  lgu: 'Cebu City',
  role: 'resident',
  createdAt: '2026-12-01T00:00:00.000Z',
};
const ben: Account = { ...ana, id: 'u2', name: 'Ben Reyes', email: 'ben@example.com' };
const PHONE = 'ExponentPushToken[phone]';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const signedOut = () => json({ code: 'SIGNED_OUT', message: 'Sign in first.' }, 401);
/** What the API answers a phone. Anything else about the account isn't kept. */
const signedIn = (user: Account, token = `${user.id}-token`) =>
  json({ redirect: false, token: 'plain', user: { ...user, image: null } }, 200, {
    'set-auth-token': token,
  });
const unreachable = () => Promise.reject(new TypeError('fetch failed'));

type Answer = () => Response | Promise<Response>;
let answers: Record<string, Answer>;
let requests: { route: string; token: string | null; body: unknown; init: RequestInit }[];
/** What's kept on the phone. */
let saved: string | null;

const storage = {
  load: async () => saved,
  save: async (value: string) => void (saved = value),
  clear: async () => void (saved = null),
};
const keep = (value: object) => (saved = JSON.stringify(value));
const kept = () => (saved === null ? null : JSON.parse(saved));
const routes = () => requests.map(({ route }) => route);

/** The app, opened. */
async function open() {
  const session = new Session(storage);
  await session.restore();
  return session;
}

const SIGN_IN = 'POST /api/auth/sign-in/email';
const SIGN_UP = 'POST /api/auth/sign-up/email';
const SIGN_OUT = 'POST /api/auth/sign-out';
const ME = 'GET /api/me';
const ADD_PHONE = 'PUT /api/devices';
const REMOVE_PHONE = 'DELETE /api/devices';

beforeEach(() => {
  platform.OS = 'android';
  saved = null;
  requests = [];
  answers = {
    [SIGN_IN]: () => signedIn(ana),
    [SIGN_UP]: () => signedIn(ana, 'new-token'),
    [SIGN_OUT]: () => json({ success: true }),
    [ME]: () => json(ana),
    [ADD_PHONE]: () => new Response(null, { status: 204 }),
    [REMOVE_PHONE]: () => new Response(null, { status: 204 }),
  };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const route = `${init.method} ${url.slice(url.indexOf('/api/'))}`;
    requests.push({
      route,
      token: new Headers(init.headers).get('authorization'),
      body: init.body ? JSON.parse(init.body as string) : undefined,
      init,
    });
    return answers[route]();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('signing in', () => {
  it('keeps the account and its token on the phone', async () => {
    const session = await open();
    expect(session.getState()).toEqual({ ready: true, user: null, isGuest: false, notice: null });
    await session.signIn(' ana@example.com ', 'secret');
    expect(requests[0].body).toEqual({ email: 'ana@example.com', password: 'secret' });
    expect(session.getState().user).toEqual(ana);
    expect(kept()).toEqual({ user: ana, token: 'u1-token' });
  });

  it('leaves the phone’s cookies out of it', async () => {
    const session = await open();
    await session.signIn(ana.email, 'secret');
    await session.check();
    expect(requests.map(({ init }) => init.credentials)).toEqual(['omit', 'omit']);
    expect(requests.map(({ token }) => token)).toEqual([null, 'Bearer u1-token']);
  });

  it('uses the cookie on the web, and keeps no token', async () => {
    platform.OS = 'web';
    answers[SIGN_IN] = () => json({ user: ana });
    const session = await open();
    await session.signIn(ana.email, 'secret');
    await session.check();
    expect(requests.map(({ init }) => init.credentials)).toEqual(['include', 'include']);
    expect(requests.map(({ token }) => token)).toEqual([null, null]);
    expect(kept()).toEqual({ user: ana });
  });

  it.each([
    ['staff', 'This is a staff account.'],
    ['admin', 'This is an admin account.'],
  ] as const)('refuses %s, and ends their session', async (role, message) => {
    answers[SIGN_IN] = () => signedIn({ ...ana, role });
    const session = await open();
    const states: unknown[] = [];
    session.subscribe(() => states.push(session.getState().user));
    const error = await session.signIn(ana.email, 'secret').catch((e: unknown) => e);
    expect(authErrorMessage(error)).toMatch(message);
    // Not even for a moment, or the app would open.
    expect(states.filter(Boolean)).toEqual([]);
    expect(kept()).toBeNull();
    expect(requests[1]).toMatchObject({ route: SIGN_OUT, token: 'Bearer u1-token' });
  });

  it.each<[string, Answer, string]>([
    [
      'a wrong password',
      () => json({ code: 'INVALID_EMAIL_OR_PASSWORD', message: '-' }, 401),
      'Email or password is incorrect.',
    ],
    [
      'too many attempts',
      () => json({ message: '-' }, 429),
      'Too many attempts. Wait a few minutes and try again.',
    ],
    [
      'no connection',
      unreachable,
      'Couldn’t reach the server. Check your internet connection and try again.',
    ],
    ['an API error', () => json({ code: 'INTERNAL', message: '-' }, 500), 'Something went wrong.'],
    ['a proxy’s page', () => new Response('<html>', { status: 200 }), 'Something went wrong.'],
  ])('explains %s', async (_, answer, message) => {
    answers[SIGN_IN] = answer;
    const session = await open();
    const error = await session.signIn(ana.email, 'secret').catch((e: unknown) => e);
    expect(authErrorMessage(error)).toMatch(message);
    expect(session.getState().user).toBeNull();
  });

  it('gives up on a server that doesn’t answer', async () => {
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    answers[SIGN_IN] = () =>
      new Promise((_, reject) => {
        timeout.signal.addEventListener('abort', () => reject(timeout.signal.reason));
        timeout.abort();
      });
    const session = await open();
    const error = await session.signIn(ana.email, 'secret').catch((e: unknown) => e);
    expect(authErrorMessage(error)).toBe('The server took too long to answer. Please try again.');
  });
});

describe('signing up', () => {
  const form = { name: ' Ana Cruz ', email: ' ana@example.com', lgu: 'Cebu City ', password: 'pw' };

  it('ends signed out, on the server too', async () => {
    const session = await open();
    await session.signUp(form);
    expect(requests[0].body).toEqual({
      name: 'Ana Cruz',
      email: 'ana@example.com',
      lgu: 'Cebu City',
      password: 'pw',
    });
    expect(requests[1]).toMatchObject({ route: SIGN_OUT, token: 'Bearer new-token' });
    expect([session.getState().user, kept()]).toEqual([null, null]);
  });

  it.each([
    [
      { code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL', message: '-' },
      'An account with this email already exists. Sign in instead.',
    ],
    // For an address that the app lets through, such as ana@example.com. with a dot at the end.
    [{ code: 'VALIDATION_ERROR', message: '[body.email] -' }, 'Enter a valid email address.'],
    [
      { code: 'INVALID_PROFILE', message: 'Use at most 100 characters.' },
      'Use at most 100 characters.',
    ],
  ])('explains a refusal (%#)', async (body, message) => {
    answers[SIGN_UP] = () => json(body, 422);
    const session = await open();
    const error = await session.signUp(form).catch((e: unknown) => e);
    expect(authErrorMessage(error)).toBe(message);
  });
});

describe('opening the app', () => {
  beforeEach(() => keep({ user: ana, token: 'u1-token' }));

  it('doesn’t wait for the API', async () => {
    const answer = Promise.withResolvers<Response>();
    answers[ME] = () => answer.promise;
    const session = new Session(storage);
    const restored = session.restore();
    expect(session.getState().ready).toBe(false);
    await vi.waitFor(() => expect(session.getState()).toMatchObject({ ready: true, user: ana }));
    answer.resolve(json({ ...ana, name: 'Ana Reyes' }));
    await restored;
    expect(session.getState().user?.name).toBe('Ana Reyes');
    expect(kept()).toEqual({ user: { ...ana, name: 'Ana Reyes' }, token: 'u1-token' });
  });

  it.each<[string, Answer]>([
    ['there’s no connection', unreachable],
    ['the API has a problem', () => json({ code: 'INTERNAL', message: '-' }, 500)],
    ['a proxy answers instead', () => new Response('<html>', { status: 401 })],
    ['a public Wi-Fi network asks to sign in', () => new Response('<html>', { status: 200 })],
  ])('keeps the person signed in when %s', async (_, answer) => {
    answers[ME] = answer;
    const session = await open();
    expect(session.getState()).toMatchObject({ user: ana, notice: null });
    expect(kept()).toEqual({ user: ana, token: 'u1-token' });
  });

  it('signs them out when the API says that the session has ended', async () => {
    answers[ME] = signedOut;
    const session = await open();
    expect(session.getState()).toMatchObject({
      ready: true,
      user: null,
      notice: 'Your session has ended. Sign in again.',
    });
    expect(kept()).toBeNull();
  });

  it('signs out someone who became staff, and says why', async () => {
    answers[ME] = () => json({ ...ana, role: 'staff' });
    keep({ user: ana, token: 'u1-token', phone: PHONE });
    const session = await open();
    expect(session.getState().user).toBeNull();
    expect(session.getState().notice).toMatch('This is a staff account.');
    expect(kept()).toBeNull();
    await vi.waitFor(() => expect(routes()).toEqual([ME, REMOVE_PHONE, SIGN_OUT]));
    expect(requests.map(({ token }) => token)).toEqual(Array(3).fill('Bearer u1-token'));
  });

  it('leaves a session alone that staff started on the dashboard in the same browser', async () => {
    platform.OS = 'web';
    answers[ME] = () => json({ ...ben, role: 'staff' });
    keep({ user: ana });
    const session = await open();
    expect(session.getState().user).toBeNull();
    expect(session.getState().notice).toMatch('This is a staff account.');
    expect(routes()).toEqual([ME]);
  });

  it('starts signed out if the saved session can’t be read', async () => {
    for (const load of [async () => 'not JSON', () => Promise.reject(new Error('Keystore'))]) {
      const session = new Session({ ...storage, load });
      await session.restore();
      expect(session.getState()).toMatchObject({ ready: true, user: null });
    }
  });
});

describe('guests', () => {
  it('need no connection, and are remembered', async () => {
    const session = await open();
    await session.signInAsGuest();
    expect((await open()).getState()).toMatchObject({ user: null, isGuest: true });
    expect(requests).toEqual([]);
  });

  it('stay guests when the API wants an account', async () => {
    const session = await open();
    await session.signInAsGuest();
    answers[ADD_PHONE] = signedOut;
    await expect(session.addPhone(PHONE)).rejects.toThrow('Sign in first.');
    expect(session.getState()).toMatchObject({ isGuest: true, notice: null });
  });
});

describe('signing out', () => {
  it('stops this phone’s notifications while the session still works', async () => {
    const session = await open();
    await session.signIn(ana.email, 'secret');
    await session.addPhone(PHONE);
    await session.signOut();
    await vi.waitFor(() => expect(routes()).toEqual([SIGN_IN, ADD_PHONE, REMOVE_PHONE, SIGN_OUT]));
    expect(requests.slice(1).map(({ token }) => token)).toEqual(Array(3).fill('Bearer u1-token'));
    expect(requests[2].body).toEqual({ token: PHONE });
    expect((await open()).getState().user).toBeNull();
  });

  it('stops them after a restart too, before the phone has its push token again', async () => {
    const before = await open();
    await before.signIn(ana.email, 'secret');
    await before.addPhone(PHONE);
    await (await open()).signOut();
    await vi.waitFor(() => expect(routes().slice(-2)).toEqual([REMOVE_PHONE, SIGN_OUT]));
  });

  it('stops them even if the API never said that it had the phone', async () => {
    const session = await open();
    await session.signIn(ana.email, 'secret');
    answers[ADD_PHONE] = unreachable;
    await expect(session.addPhone(PHONE)).rejects.toThrow();
    await (await open()).signOut();
    await vi.waitFor(() => expect(routes().slice(-2)).toEqual([REMOVE_PHONE, SIGN_OUT]));
  });

  it('doesn’t wait for the API, nor need it', async () => {
    const session = await open();
    await session.signIn(ana.email, 'secret');
    await session.addPhone(PHONE);
    answers[REMOVE_PHONE] = unreachable;
    answers[SIGN_OUT] = () => new Promise(() => {});
    await session.signOut();
    expect(session.getState()).toMatchObject({ user: null, notice: null });
    expect(kept()).toBeNull();
  });

  it('is over before the next sign-in starts', async () => {
    const session = await open();
    await session.signIn(ana.email, 'secret');
    const late = Promise.withResolvers<Response>();
    answers[SIGN_OUT] = () => late.promise;
    await session.signOut();
    answers[SIGN_IN] = () => signedIn(ben);
    const next = session.signIn(ben.email, 'secret');
    await Promise.resolve();
    expect(routes().filter((route) => route === SIGN_IN)).toHaveLength(1);
    late.resolve(json({ success: true }));
    await next;
    expect(session.getState().user).toEqual(ben);
  });
});

describe('an answer that comes late', () => {
  /** Ana's session, with a request that's still on its way when `then` happens. */
  async function late(then: (session: Session) => Promise<unknown>, answer: Response) {
    const pending = Promise.withResolvers<Response>();
    const session = await open();
    await session.signIn(ana.email, 'secret');
    answers[ME] = () => pending.promise;
    const check = session.check();
    await then(session);
    pending.resolve(answer);
    await check;
    return session;
  }
  const signOut = (session: Session) => session.signOut();
  const signInAsBen = async (session: Session) => {
    await session.signOut();
    answers[SIGN_IN] = () => signedIn(ben);
    await session.signIn(ben.email, 'secret');
  };

  it('doesn’t sign anyone back in after sign-out', async () => {
    const session = await late(signOut, json(ana));
    expect([session.getState().user, kept()]).toEqual([null, null]);
  });

  it('about an earlier session changes nothing for the next person', async () => {
    for (const answer of [json(ana), signedOut(), json({ ...ana, role: 'staff' })]) {
      const session = await late(signInAsBen, answer);
      expect(session.getState()).toMatchObject({ user: ben, notice: null });
      expect(kept()).toEqual({ user: ben, token: 'u2-token' });
      await session.signOut();
      answers[SIGN_IN] = () => signedIn(ana);
    }
  });
});

it('saves in order, so that a slow write can’t bring back a session', async () => {
  const slow = Promise.withResolvers<void>();
  const session = new Session({
    ...storage,
    save: async (value) => {
      await slow.promise;
      saved = value;
    },
  });
  await session.restore();
  const signedInNow = session.signIn(ana.email, 'secret');
  await vi.waitFor(() => expect(session.getState().user).toEqual(ana));
  const signedOutNow = session.signOut();
  slow.resolve();
  await Promise.all([signedInNow, signedOutNow]);
  expect(kept()).toBeNull();
});
