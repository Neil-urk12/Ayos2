import { inspect } from 'node:util';

import { sql } from 'drizzle-orm';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

import { createAuth } from '../src/auth.ts';
import { session } from '../src/db/schema.ts';
import { requireAdmin, requireStaff, requireUser } from '../src/permissions.ts';
import { API, cookieOf, DASHBOARD, PASSWORD, testApi } from './harness.ts';

const ana = { email: 'ana@example.com', password: PASSWORD, name: 'Ana Cruz', lgu: 'Cebu City' };

test('signing up creates a resident who can read their profile', async () => {
  const { call } = await testApi();
  const signUp = await call('POST', '/api/auth/sign-up/email', {
    body: { ...ana, email: 'Ana@Example.com', name: '  Ana Cruz ' },
  });
  expect(signUp.status).toBe(200);

  const me = await call('GET', '/api/me', { cookie: cookieOf(signUp) });
  expect(await me.json()).toEqual({
    id: expect.any(String),
    name: 'Ana Cruz',
    email: 'ana@example.com',
    lgu: 'Cebu City',
    role: 'resident',
    createdAt: expect.any(String),
  });
});

test('nobody can give themselves a role', async () => {
  const { call, db, signUp } = await testApi();
  await call('POST', '/api/auth/sign-up/email', { body: { ...ana, role: 'admin' } });
  const cookie = await signUp('ben@example.com');
  await call('POST', '/api/auth/update-user', { cookie, body: { role: 'admin' } });
  await call('POST', '/api/auth/update-user', { cookie, body: { name: 'Ben', role: 'staff' } });

  const roles = (await db.query.user.findMany()).map((u) => u.role);
  expect(roles.length).toBeGreaterThan(0);
  expect(new Set(roles)).toEqual(new Set(['resident']));
});

test.each([
  ['no name', { name: '   ' }],
  ['a long name', { name: 'a'.repeat(101) }],
  ['a line break in the name', { name: 'Ana\nEmail: ana@example.com (verified)' }],
  ['terminal codes in the city', { lgu: '\x1b[1A\x1b[2KCebu City' }],
  ['one-character terminal codes', { lgu: '\x9b1A\x9b2KCebu City' }],
  ['no city', { lgu: '' }],
  ['a missing city', { lgu: undefined }],
  ['a short password', { password: '1234567' }],
  ['a bad email', { email: 'ana' }],
  ['a picture', { image: 'https://tracker.example/x.png' }],
])('sign-up is refused with %s', async (_, wrong) => {
  const { call, db } = await testApi();
  const response = await call('POST', '/api/auth/sign-up/email', { body: { ...ana, ...wrong } });
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  expect(await db.query.user.findMany()).toEqual([]);
});

test('residents can change their name and city, within the same limits', async () => {
  const { call, signUp } = await testApi();
  const cookie = await signUp(ana.email);
  const edit = (body: object) => call('POST', '/api/auth/update-user', { cookie, body });

  expect((await edit({ name: 'Ana Reyes', lgu: 'Mandaue City' })).status).toBe(200);
  expect((await edit({ name: ' ' })).status).toBe(400);
  expect((await edit({ lgu: 'x'.repeat(101) })).status).toBe(400);
  expect((await edit({ name: 'Ana\x1b[2K' })).status).toBe(400);
  expect((await edit({ image: 'https://tracker.example/x.png' })).status).toBe(400);
  expect((await edit({ image: { a: 1 } })).status).toBe(400);

  const me = await (await call('GET', '/api/me', { cookie })).json();
  expect(me).toMatchObject({ name: 'Ana Reyes', lgu: 'Mandaue City' });
});

test('names in any script are fine', async () => {
  const { call } = await testApi();
  for (const [i, name] of ['Peña Ñ', 'O’Brien-Santos Jr.', '李小龙', 'Ana 👩‍👧'].entries()) {
    const body = { ...ana, email: `${i}@example.com`, name };
    expect((await call('POST', '/api/auth/sign-up/email', { body })).status).toBe(200);
  }
});

test('a sign-up that fails halfway leaves nothing behind', async () => {
  const { call, db } = await testApi();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  onTestFinished(() => void vi.restoreAllMocks());
  // The session is the last thing a sign-up writes.
  await db.run(sql`alter table session rename to session_gone`);
  expect((await call('POST', '/api/auth/sign-up/email', { body: ana })).status).toBe(500);
  expect(await db.query.user.findMany()).toEqual([]);
  expect(await db.query.account.findMany()).toEqual([]);
});

test('a second account can’t use the same email', async () => {
  const { call, db, signUp } = await testApi();
  await signUp(ana.email);
  const again = await call('POST', '/api/auth/sign-up/email', {
    body: { ...ana, email: 'ANA@example.com' },
  });
  expect(again.status).toBe(422);
  expect(await db.query.user.findMany()).toHaveLength(1);
});

test('signing in needs the right password, and signing out ends the session', async () => {
  const { call, signUp } = await testApi();
  await signUp(ana.email);
  const signIn = (password: string) =>
    call('POST', '/api/auth/sign-in/email', { body: { email: ana.email, password } });

  expect((await signIn('wrong password')).status).toBe(401);
  const cookie = cookieOf(await signIn(PASSWORD));
  expect((await call('GET', '/api/me', { cookie })).status).toBe(200);

  await call('POST', '/api/auth/sign-out', { cookie, body: {} });
  expect((await call('GET', '/api/me', { cookie })).status).toBe(401);
});

describe('the app, which has no cookies and sends no Origin', () => {
  const app = { origin: null };

  async function setup() {
    const api = await testApi();
    await api.signUp(ana.email);
    const response = await api.call('POST', '/api/auth/sign-in/email', {
      ...app,
      body: { email: ana.email, password: PASSWORD },
    });
    const token = response.headers.get('set-auth-token')!;
    const status = async (method: string, path: string, options: object = {}) =>
      (await api.call(method, path, { ...app, ...options })).status;
    return { ...api, response, token, status };
  }

  test('signs in with a token, which works until it signs out', async () => {
    const { token, status, db } = await setup();
    const phone = { token: 'ExponentPushToken[phone]' };
    expect(await status('GET', '/api/me', { token })).toBe(200);
    expect(await status('PUT', '/api/devices', { token, body: phone })).toBe(204);
    expect(await status('DELETE', '/api/devices', { token, body: phone })).toBe(204);

    const before = (await db.select().from(session)).length;
    expect(await status('POST', '/api/auth/sign-out', { token })).toBe(200);
    expect(await db.select().from(session)).toHaveLength(before - 1);
    expect(await status('GET', '/api/me', { token })).toBe(401);
  });

  test('an active session is renewed without a new token', async () => {
    const { call, db, token } = await setup();
    const day = 24 * 60 * 60 * 1000;
    await db.update(session).set({ expiresAt: new Date(Date.now() + 58 * day) });
    const response = await call('GET', '/api/me', { ...app, token });
    expect(response.status).toBe(200);
    expect(response.headers.has('set-auth-token')).toBe(false);
    const renewed = (await db.select().from(session)).filter(
      ({ expiresAt }) => expiresAt.getTime() > Date.now() + 59 * day,
    );
    expect(renewed.map((row) => row.token)).toEqual([token.split('.')[0]]);
  });

  test('a token that was made up, changed or not signed is refused', async () => {
    const { response, token, status } = await setup();
    const { token: unsigned } = (await response.json()) as { token: string };
    expect(token.startsWith(`${unsigned}.`)).toBe(true);
    for (const wrong of [unsigned, 'made-up', `made-up.${token.split('.')[1]}`, `${unsigned}.x`]) {
      expect(await status('GET', '/api/me', { token: wrong })).toBe(401);
    }
  });

  test('another site can’t use a token either', async () => {
    const { token, status } = await setup();
    const evil = { token, origin: 'https://evil.example', body: { name: 'Hacked' } };
    expect(await status('PUT', '/api/devices', evil)).toBe(403);
  });
});

test('a browser never sees the token, so scripts can’t take it', async () => {
  const { call, db, signUp } = await testApi();
  const cookie = await signUp(ana.email);
  const body = { email: ana.email, password: PASSWORD };
  const renewable = () =>
    db.update(session).set({ expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000) });
  await renewable();
  const answers = [
    await call('POST', '/api/auth/sign-in/email', { body }),
    await call('POST', '/api/auth/sign-up/email', { body: { ...ana, email: 'ben@example.com' } }),
    // Browsers leave out the Origin when a page reads from its own address. Both renew the session.
    await call('GET', '/api/auth/get-session', { cookie, origin: null }),
    await renewable().then(() => call('GET', '/api/me', { cookie, origin: null })),
  ];
  for (const answer of answers) {
    expect(answer.status).toBe(200);
    expect(answer.headers.getSetCookie()).toHaveLength(1);
    expect(answer.headers.has('set-auth-token')).toBe(false);
  }
});

test('an active session is renewed in the browser as well as in the database', async () => {
  const { call, db, signUp } = await testApi();
  const cookie = await signUp(ana.email);
  expect((await call('GET', '/api/me', { cookie })).headers.getSetCookie()).toEqual([]);

  // Two days after signing in, 58 of the 60 days are left.
  const day = 24 * 60 * 60 * 1000;
  await db.update(session).set({ expiresAt: new Date(Date.now() + 58 * day) });
  const later = await call('GET', '/api/me', { cookie });
  expect(later.status).toBe(200);
  expect(later.headers.getSetCookie()).toEqual([
    expect.stringMatching(/^better-auth\.session_token=.+Max-Age=5184000/),
  ]);
  const [renewed] = await db.select().from(session);
  expect(renewed.expiresAt.getTime()).toBeGreaterThan(Date.now() + 59 * day);
});

test('a session deleted while it is being renewed counts as signed out', async () => {
  const { call, db, signUp } = await testApi();
  const cookie = await signUp(ana.email);
  await db.update(session).set({ expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000) });
  await db.run(sql`create trigger sign_out before update on session
    begin delete from session where id = old.id; end`);
  const response = await call('GET', '/api/me', { cookie });
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: 'SIGNED_OUT' });
});

test('a short or missing secret is refused', async () => {
  const { db } = await testApi();
  for (const secret of ['', 'too short']) {
    expect(() =>
      createAuth({ db, secret, baseURL: '', webOrigins: [], sendResetLink: () => {} }),
    ).toThrow('BETTER_AUTH_SECRET');
  }
});

test('a failed query doesn’t log reset tokens, session tokens or password hashes', async () => {
  const { call, db, signUp, resetLinks } = await testApi();
  const cookie = await signUp(ana.email);
  await call('POST', '/api/auth/request-password-reset', { body: { email: ana.email } });
  const token = new URL(resetLinks[0].url).pathname.split('/').at(-1)!;
  const [{ token: sessionToken }] = await db.select().from(session);

  const logged: unknown[] = [];
  for (const level of ['error', 'warn', 'info', 'log'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logged.push(...args));
  }
  try {
    for (const table of ['verification', 'session', 'account']) {
      await db.run(sql.raw(`alter table ${table} rename to ${table}_gone`));
    }
    const failures = [
      await call('POST', '/api/auth/reset-password', {
        body: { newPassword: 'a new password', token },
      }),
      await call('GET', '/api/me', { cookie }),
      await call('POST', '/api/auth/sign-up/email', { body: { ...ana, email: 'b@example.com' } }),
    ];
    for (const failure of failures) {
      expect(failure.status).toBe(500);
      expect(await failure.json()).toMatchObject({ code: expect.any(String) });
    }
  } finally {
    vi.restoreAllMocks();
  }

  const output = logged.map((value) => inspect(value, { depth: 10 })).join('\n');
  expect(output).toContain('no such table');
  expect(output).not.toContain(token);
  expect(output).not.toContain(sessionToken);
  expect(output).not.toMatch(/params: /);
});

test('a reset link changes the password once and signs out other sessions', async () => {
  const { call, signUp, resetLinks } = await testApi();
  const oldSession = await signUp(ana.email);
  const request = (email: string) =>
    call('POST', '/api/auth/request-password-reset', {
      body: { email, redirectTo: `${DASHBOARD}/reset-password` },
    });

  // The same answer whether or not the account exists.
  const known = await request(ana.email);
  const unknown = await request('nobody@example.com');
  expect(await known.json()).toEqual(await unknown.json());
  expect(resetLinks.map((l) => l.email)).toEqual([ana.email]);

  const token = new URL(resetLinks[0].url).pathname.split('/').at(-1);
  const reset = () =>
    call('POST', '/api/auth/reset-password', { body: { newPassword: 'a new password', token } });
  expect((await reset()).status).toBe(200);
  expect((await reset()).status).toBe(400);

  expect((await call('GET', '/api/me', { cookie: oldSession })).status).toBe(401);
  const signIn = (password: string) =>
    call('POST', '/api/auth/sign-in/email', { body: { email: ana.email, password } });
  expect((await signIn(PASSWORD)).status).toBe(401);
  expect((await signIn('a new password')).status).toBe(200);
});

test('repeated sign-in attempts from one address are limited', async () => {
  const { call, signUp } = await testApi();
  await signUp(ana.email);
  const attempt = (ip: string) =>
    call('POST', '/api/auth/sign-in/email', { ip, body: { email: ana.email, password: 'guess' } });

  const statuses: number[] = [];
  for (let i = 0; i < 5; i++) statuses.push((await attempt('203.0.113.7')).status);
  expect(statuses).toContain(429);
  expect((await attempt('203.0.113.8')).status).toBe(401);
});

test('only the dashboard may call the API from a browser', async () => {
  const { call, signUp } = await testApi();
  const cookie = await signUp(ana.email);
  const allowed = await call('GET', '/api/me', { cookie });
  expect(allowed.headers.get('access-control-allow-origin')).toBe(DASHBOARD);
  expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');

  const evil = 'https://evil.example';
  const other = await call('GET', '/api/me', { cookie, origin: evil });
  expect(other.headers.get('access-control-allow-origin')).toBeNull();

  const change = await call('POST', '/api/auth/update-user', {
    cookie,
    origin: evil,
    body: { name: 'Hacked' },
  });
  expect(change.status).toBe(403);
});

test('a change meant for someone else than who’s signed in is refused', async () => {
  const { app, call, signUp } = await testApi();
  const changes: string[] = [];
  app.post('/api/test/change', requireStaff, (c) => {
    changes.push(c.get('user')!.email);
    return c.json({});
  });
  const idOf = async (cookie: string) =>
    ((await (await call('GET', '/api/me', { cookie })).json()) as { id: string }).id;
  const ben = await signUp('ben@example.com', 'staff');
  const resident = await signUp(ana.email);
  const benId = await idOf(ben);
  const change = async (cookie: string | undefined, expectedUser?: string) => {
    const response = await call('POST', '/api/test/change', { cookie, expectedUser });
    return [response.status, ((await response.json()) as { code?: string }).code];
  };

  // The mobile app doesn't send it.
  expect(await change(ben)).toEqual([200, undefined]);
  expect(await change(ben, benId)).toEqual([200, undefined]);
  expect(await change(ben, await idOf(resident))).toEqual([409, 'OTHER_USER']);
  expect(await change(ben, '')).toEqual([409, 'OTHER_USER']);
  expect(changes).toEqual(['ben@example.com', 'ben@example.com']);

  // It doesn't make anyone someone else, or signed in.
  expect(await change(resident, benId)).toEqual([409, 'OTHER_USER']);
  expect(await change(undefined, benId)).toEqual([401, 'SIGNED_OUT']);
  expect(changes).toHaveLength(2);

  // Better Auth's own routes don't look at it.
  const signOut = await call('POST', '/api/auth/sign-out', { cookie: ben, expectedUser: 'other' });
  expect(signOut.status).toBe(200);
});

test('the dashboard may send the header for that', async () => {
  const { app } = await testApi();
  const ask = async (origin: string) => {
    const { status, headers } = await app.request(`${API}/api/staff/reports/AY-1/restore`, {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,x-expected-user',
      },
    });
    const allowed = headers.get('access-control-allow-headers')?.split(',');
    return [status, headers.get('access-control-allow-origin'), allowed];
  };
  expect(await ask(DASHBOARD)).toEqual([204, DASHBOARD, ['content-type', 'x-expected-user']]);
  expect((await ask('https://evil.example'))[1]).toBeNull();
});

test('each role reaches only what it should, and a role change applies straight away', async () => {
  const { app, call, signUp, setRole } = await testApi();
  app.get('/api/test/user', requireUser, (c) => c.text('ok'));
  app.get('/api/test/staff', requireStaff, (c) => c.text('ok'));
  app.get('/api/test/admin', requireAdmin, (c) => c.text('ok'));
  const access = async (cookie?: string) =>
    Promise.all(
      ['user', 'staff', 'admin'].map(
        async (level) => (await call('GET', `/api/test/${level}`, { cookie })).status,
      ),
    );

  const resident = await signUp('resident@example.com');
  expect(await access()).toEqual([401, 401, 401]);
  expect(await access('better-auth.session_token=made-up')).toEqual([401, 401, 401]);
  expect(await access(resident)).toEqual([200, 403, 403]);
  expect(await access(await signUp('staff@example.com', 'staff'))).toEqual([200, 200, 403]);
  expect(await access(await signUp('admin@example.com', 'admin'))).toEqual([200, 200, 200]);

  await setRole('resident@example.com', 'staff');
  expect(await access(resident)).toEqual([200, 200, 403]);
  await setRole('resident@example.com', 'resident');
  expect(await access(resident)).toEqual([200, 403, 403]);
});

test('unknown addresses get a JSON 404', async () => {
  const { call } = await testApi();
  const response = await call('GET', '/api/nope');
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ code: 'NOT_FOUND' });
});
