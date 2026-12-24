// Safety tips: anyone can read them, and only admins can change them. Includes the tips case from
// firebase/tests/rules.test.mjs.
import { asc, eq } from 'drizzle-orm';
import { expect, test } from 'vitest';

import { tips } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import type { UserRole } from '../src/domain.ts';
import { testApi } from './harness.ts';

const TIP = {
  audience: 'motorists',
  order: 1,
  icon: 'alert',
  category: 'Road damage',
  title: 'Slow down near schools',
  body: 'Children may cross.\nLook both ways.',
};

async function setup() {
  const api = await testApi();
  const admin = await api.signUp('admin@example.com', 'admin');
  const send = async (method: string, path: string, body?: unknown, cookie = admin) => {
    const response = await api.call(method, `/api/tips${path}`, { cookie, body });
    const answer = response.status === 204 ? null : await response.json();
    return { status: response.status, body: answer as Record<string, any> };
  };
  const list = async (cookie?: string) => {
    const response = await api.call('GET', '/api/tips', { cookie });
    expect(response.status).toBe(200);
    return ((await response.json()) as { tips: Record<string, unknown>[] }).tips;
  };
  const rows = () => api.db.select().from(tips).orderBy(asc(tips.id));
  return { ...api, send, list, rows };
}

test('everyone can read tips, and only admins can change them', async () => {
  const { db, send, list, rows, signUp } = await setup();
  await db.insert(tips).values({ id: 'tip-1', ...TIP });
  const before = await rows();
  const cookies: [string, number][] = [['', 401]];
  for (const role of ['resident', 'staff'] satisfies UserRole[]) {
    cookies.push([await signUp(`${role}@example.com`, role), 403]);
  }
  for (const [cookie, status] of cookies) {
    expect(await list(cookie)).toEqual([{ id: 'tip-1', ...TIP }]);
    expect((await send('POST', '', TIP, cookie)).status).toBe(status);
    expect((await send('PATCH', '/tip-1', { order: 2 }, cookie)).status).toBe(status);
    expect((await send('DELETE', '/tip-1', undefined, cookie)).status).toBe(status);
  }
  expect(await rows()).toEqual(before);
});

test('an admin can add, edit and delete a tip', async () => {
  const { send, list, rows, db } = await setup();
  const added = await send('POST', '', { ...TIP, title: '  Slow down near schools ' });
  expect(added).toEqual({ status: 201, body: { id: expect.any(String), ...TIP } });
  const { id } = added.body;
  await db.update(tips).set({ updatedAt: new Date(0) });

  const edited = await send('PATCH', `/${id}`, { audience: 'all', order: 0 });
  expect(edited).toEqual({ status: 200, body: { id, ...TIP, audience: 'all', order: 0 } });
  expect(await list()).toEqual([edited.body]);
  expect((await rows())[0].updatedAt.getTime()).toBeGreaterThan(0);

  expect((await send('DELETE', `/${id}`)).status).toBe(204);
  expect(await list()).toEqual([]);
});

test('changing one tip leaves the others alone', async () => {
  const { db, send, rows } = await setup();
  await seed(db);
  const before = await rows();
  await send('PATCH', '/c-2', { title: 'New title' });
  await send('DELETE', '/m-1');
  const after = await rows();
  expect(after.map(({ id }) => id)).toEqual(
    before.map(({ id }) => id).filter((id) => id !== 'm-1'),
  );
  const others = (all: typeof before) => all.filter(({ id }) => id !== 'c-2' && id !== 'm-1');
  expect(others(after)).toEqual(others(before));
  expect(after.find(({ id }) => id === 'c-2')!.title).toBe('New title');
});

test('two admins can edit different fields at once', async () => {
  const { db, send, list } = await setup();
  await db.insert(tips).values({ id: 'tip-1', ...TIP });
  await Promise.all([
    send('PATCH', '/tip-1', { title: 'New title' }),
    send('PATCH', '/tip-1', { order: 5 }),
  ]);
  expect(await list()).toEqual([{ id: 'tip-1', ...TIP, title: 'New title', order: 5 }]);
});

test('a tip that was deleted meanwhile can’t be changed, and doesn’t come back', async () => {
  const { send, rows } = await setup();
  for (const result of [
    await send('PATCH', '/gone', { title: 'New title' }),
    await send('DELETE', '/gone'),
  ]) {
    expect(result).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
  }
  expect(await rows()).toEqual([]);
});

test('tips come in order of position, and the same way round each time if two share one', async () => {
  const { db, list } = await setup();
  await db.insert(tips).values([
    { ...TIP, id: 'd', order: 10 },
    { ...TIP, id: 'c', order: 2 },
    { ...TIP, id: 'a', order: 2 },
    { ...TIP, id: 'b', order: 1, audience: 'all' },
  ]);
  expect((await list()).map(({ id }) => id)).toEqual(['b', 'a', 'c', 'd']);
});

test.each<[string, Record<string, unknown>]>([
  ['audience', { audience: 'drivers' }],
  ['order', { order: -1 }],
  ['order', { order: 1.5 }],
  ['order', { order: '1' }],
  ['icon', { icon: 'skull' }],
  ['category', { category: '  ' }],
  ['category', { category: 'x'.repeat(41) }],
  ['title', { title: '' }],
  ['title', { title: 'x'.repeat(121) }],
  ['body', { body: ' \n' }],
  ['body', { body: 'x'.repeat(601) }],
  ['body', { body: null }],
  ['', { id: 'mine' }],
])('refuses a wrong %s in a new tip and in an edit: %j', async (field, wrong) => {
  const { db, send, rows } = await setup();
  await db.insert(tips).values({ id: 'tip-1', ...TIP });
  const before = await rows();
  const refused = { status: 400, body: { code: 'INVALID', field } };
  expect(await send('POST', '', { ...TIP, ...wrong })).toMatchObject(refused);
  expect(await send('PATCH', '/tip-1', wrong)).toMatchObject(refused);
  expect(await rows()).toEqual(before);
});

test('a new tip needs every field, and an edit at least one', async () => {
  const { db, send, rows } = await setup();
  for (const field of Object.keys(TIP)) {
    const body = { ...TIP, [field]: undefined };
    expect(await send('POST', '', body)).toMatchObject({ status: 400, body: { field } });
  }
  expect(await rows()).toEqual([]);
  await db.insert(tips).values({ id: 'tip-1', ...TIP });
  expect((await send('PATCH', '/tip-1', {})).status).toBe(400);
});

test('the built-in tips can be saved again as they are', async () => {
  const { db, send } = await setup();
  await seed(db);
  const all = await db.select().from(tips);
  expect(all.length).toBeGreaterThan(0);
  for (const { id, updatedAt: _, ...tip } of all) {
    expect(await send('PATCH', `/${id}`, tip)).toEqual({ status: 200, body: { id, ...tip } });
  }
  expect(await db.select().from(tips).where(eq(tips.order, 1))).toHaveLength(3);
});
