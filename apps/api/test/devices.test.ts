// The phones that get someone's notifications. Includes the "push notification tokens" cases of
// firebase/tests/rules.test.mjs.
import { eq } from 'drizzle-orm';
import { expect, test } from 'vitest';

import { pushTokens, user } from '../src/db/schema.ts';
import { testApi } from './harness.ts';

const PHONE = 'ExponentPushToken[alices-phone_1]';

async function setup() {
  const api = await testApi();
  const people = {
    alice: await api.signUp('alice@example.com'),
    bob: await api.signUp('bob@example.com'),
  };
  type Person = keyof typeof people | 'guest';
  const send = async (method: string, person: Person, body: unknown) =>
    api.call(method, '/api/devices', {
      cookie: person === 'guest' ? undefined : people[person],
      body,
    });
  const add = async (person: Person, token: unknown) =>
    (await send('PUT', person, { token })).status;
  const remove = async (person: Person, token: unknown) =>
    (await send('DELETE', person, { token })).status;
  const idOf = async (person: string) =>
    (await api.db.query.user.findFirst({ where: eq(user.email, `${person}@example.com`) }))!.id;
  /** Whose each phone is. */
  const phones = async () => {
    const rows = await api.db
      .select({ token: pushTokens.token, email: user.email })
      .from(pushTokens)
      .innerJoin(user, eq(user.id, pushTokens.userId));
    return Object.fromEntries(rows.map(({ token, email }) => [token, email.split('@')[0]]));
  };
  return { ...api, people, send, add, remove, idOf, phones };
}

test('people can add and remove their own phones', async () => {
  const { add, remove, phones } = await setup();
  const tablet = 'ExpoPushToken[alices-tablet]';
  expect(await add('alice', PHONE)).toBe(204);
  expect(await add('alice', PHONE)).toBe(204);
  expect(await add('alice', tablet)).toBe(204);
  expect(await phones()).toEqual({ [PHONE]: 'alice', [tablet]: 'alice' });
  expect(await remove('alice', PHONE)).toBe(204);
  expect(await remove('alice', PHONE)).toBe(204);
  expect(await phones()).toEqual({ [tablet]: 'alice' });
});

test('guests have no notifications', async () => {
  const { add, remove, phones } = await setup();
  await add('alice', PHONE);
  expect(await add('guest', 'ExponentPushToken[guest]')).toBe(401);
  expect(await remove('guest', PHONE)).toBe(401);
  expect(await phones()).toEqual({ [PHONE]: 'alice' });
});

test('a phone belongs to whoever signed in on it last', async () => {
  const { add, remove, phones } = await setup();
  await add('alice', PHONE);
  expect(await add('bob', PHONE)).toBe(204);
  expect(await phones()).toEqual({ [PHONE]: 'bob' });
  // Alice's sign-out arrives late. It mustn't stop Bob's notifications.
  expect(await remove('alice', PHONE)).toBe(204);
  expect(await phones()).toEqual({ [PHONE]: 'bob' });
});

test.each([
  [
    'a Firebase token',
    'dGVzdA:APA91bHPRgkF3JUikC4ENAHEeMrd41Zxv3hVZjC9KtT8OvPVGJ-hQMRKRrZuJAEcl7B',
  ],
  ['no token', undefined],
  ['an empty one', 'ExponentPushToken[]'],
  ['text around it', `x${PHONE}`],
  ['a line break', `${PHONE}\n`],
  ['a very long one', `ExponentPushToken[${'x'.repeat(101)}]`],
])('refuses %s', async (_, token) => {
  const { add, remove, phones } = await setup();
  expect(await add('alice', token)).toBe(400);
  expect(await remove('alice', token)).toBe(400);
  expect(await phones()).toEqual({});
});

test('nobody can say whose phone it is', async () => {
  const { send, idOf, phones } = await setup();
  const response = await send('PUT', 'bob', { token: PHONE, userId: await idOf('alice') });
  expect(response.status).toBe(400);
  expect(await phones()).toEqual({});
});

test('only the 10 newest phones are kept, and only that person’s are dropped', async () => {
  const { add, phones, idOf, db } = await setup();
  const alice = await idOf('alice');
  const old = Array.from({ length: 10 }, (_, i) => ({
    token: `ExponentPushToken[old-${i}]`,
    userId: alice,
    createdAt: new Date(Date.UTC(2026, 0, 20 - i)),
  }));
  await db.insert(pushTokens).values(old);
  await db.insert(pushTokens).values({
    token: 'ExponentPushToken[bobs]',
    userId: await idOf('bob'),
    createdAt: new Date(0),
  });

  // Already there, so nothing to make room for.
  await add('alice', old[9].token);
  expect(Object.keys(await phones())).toHaveLength(11);
  await add('alice', PHONE);
  const kept = await phones();
  expect(Object.keys(kept)).toHaveLength(11);
  expect(kept).toMatchObject({ [PHONE]: 'alice', 'ExponentPushToken[bobs]': 'bob' });
  expect(kept).not.toHaveProperty([old[9].token]);
  // Taking one over from someone else makes it the newest.
  await add('alice', 'ExponentPushToken[bobs]');
  expect(await phones()).toMatchObject({ 'ExponentPushToken[bobs]': 'alice', [PHONE]: 'alice' });
  expect(await phones()).not.toHaveProperty([old[8].token]);
});

test('a password reset forgets that person’s phones', async () => {
  const { add, phones, call, resetLinks } = await setup();
  await add('alice', PHONE);
  await add('bob', 'ExponentPushToken[bobs]');
  await call('POST', '/api/auth/request-password-reset', { body: { email: 'alice@example.com' } });
  const token = new URL(resetLinks[0].url).pathname.split('/').at(-1);
  const body = { newPassword: 'a new password', token };
  expect((await call('POST', '/api/auth/reset-password', { body })).status).toBe(200);
  expect(await phones()).toEqual({ 'ExponentPushToken[bobs]': 'bob' });
});
