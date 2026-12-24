// Who may do what with reports, carried over from firebase/tests/rules.test.mjs, and what each
// change does to the report.
import { eq } from 'drizzle-orm';
import { expect, test } from 'vitest';

import { confirmations, reports, supporters, user } from '../src/db/schema.ts';
import { testApi } from './harness.ts';

const ID = 'AY-ALYCE234';
const newReport = (extra: object = {}) => ({
  id: ID,
  category: 'road',
  description: 'Big pothole near the school',
  danger: false,
  street: 'Rizal St',
  area: 'Poblacion',
  latitude: 10.3325,
  longitude: 123.8955,
  accuracy: 12,
  ...extra,
});

/** Alice's report, with Bob, a staff member and a guest around it. */
async function setup() {
  const api = await testApi();
  const people = {
    alice: await api.signUp('alice@example.com'),
    bob: await api.signUp('bob@example.com'),
    staff: await api.signUp('staff@example.com', 'staff'),
    guest: undefined,
  };
  type Person = keyof typeof people;
  const as = async (person: Person, method: string, path: string, body?: unknown) => {
    const response = await api.call(method, `/api${path}`, { cookie: people[person], body });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  expect((await as('alice', 'POST', '/reports', newReport())).status).toBe(201);
  const change = (fields: Partial<typeof reports.$inferInsert>, id = ID) =>
    api.db.update(reports).set(fields).where(eq(reports.id, id));
  const row = async (id = ID) =>
    (await api.db.query.reports.findFirst({ where: eq(reports.id, id) }))!;
  return { ...api, as, change, row };
}

test('a new report starts as received, with its reporter counted', async () => {
  const { as, db, row } = await setup();
  expect((await as('alice', 'GET', `/reports/${ID}`)).body).toMatchObject({
    id: ID,
    title: 'Road damage on Rizal St',
    status: 'received',
    reportCount: 1,
    mine: true,
    myAnswer: null,
    createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
  });
  const alice = await db.query.user.findFirst({ where: eq(user.email, 'alice@example.com') });
  expect((await row()).reporterId).toBe(alice!.id);
  expect(await db.select().from(supporters)).toMatchObject([
    { userId: alice!.id, saidSame: false },
  ]);
});

test('sending a report again doesn’t file it twice, and nobody can take over its id', async () => {
  const { as, db } = await setup();
  const again = await as('alice', 'POST', '/reports', newReport());
  expect(again).toMatchObject({ status: 200, body: { id: ID, reportCount: 1 } });
  expect(await as('bob', 'POST', '/reports', newReport({ description: 'Mine now' }))).toMatchObject(
    {
      status: 409,
      body: { code: 'ID_TAKEN' },
    },
  );
  expect(await db.select().from(reports)).toHaveLength(1);
  expect(await db.select().from(supporters)).toHaveLength(1);
});

test.each([
  ['no location', { latitude: undefined }],
  ['a location as text', { latitude: '10.3' }],
  ['a location off the globe', { longitude: 181 }],
  ['a negative accuracy', { accuracy: -1 }],
  ['an unknown category', { category: 'noise' }],
  ['an empty street', { street: ' ' }],
  ['a line break in the street', { street: 'Rizal\nSt' }],
  ['a long description', { description: 'x'.repeat(2001) }],
  ['danger as text', { danger: 'no' }],
  ['a made-up id', { id: '../etc' }],
  ['someone else’s name on it', { reporterId: 'bob' }],
  ['a status', { status: 'resolved' }],
  ['a report count', { reportCount: 50 }],
  ['its own title', { title: 'Free money' }],
])('a report is refused with %s', async (_, wrong) => {
  const { as, db } = await setup();
  const response = await as('bob', 'POST', '/reports', newReport({ id: 'AY-BEB23456', ...wrong }));
  expect(response).toMatchObject({ status: 400, body: { message: expect.any(String) } });
  expect(await db.select().from(reports)).toHaveLength(1);
  // The same report without the mistake is fine.
  expect((await as('bob', 'POST', '/reports', newReport({ id: 'AY-BEB23456' }))).status).toBe(201);
});

test('a report can say which similar one it is different from, if that still exists', async () => {
  const { as, row } = await setup();
  await as('bob', 'POST', '/reports', newReport({ id: 'AY-BEB23456', differentFrom: ID }));
  await as('bob', 'POST', '/reports', newReport({ id: 'AY-BEB23457', differentFrom: 'AY-GONE' }));
  expect((await row('AY-BEB23456')).differentFrom).toBe(ID);
  expect((await row('AY-BEB23457')).differentFrom).toBeNull();
});

test('guests can browse reports but not change anything', async () => {
  const { as, row } = await setup();
  const before = await row();
  expect((await as('guest', 'GET', '/reports')).body.reports).toMatchObject([
    { id: ID, mine: false },
  ]);
  expect((await as('guest', 'GET', `/reports/${ID}`)).status).toBe(200);

  for (const [method, path, body] of [
    ['GET', '/reports/mine'],
    ['POST', '/reports', newReport({ id: 'AY-GUEST234' })],
    ['PATCH', `/reports/${ID}`, { danger: true }],
    ['POST', `/reports/${ID}/join`],
    ['POST', `/reports/${ID}/confirm`, { value: 'fixed' }],
    ['POST', `/reports/${ID}/answer-fix`, { fixed: true }],
  ] as const) {
    expect(await as('guest', method, path, body)).toMatchObject({
      status: 401,
      body: { code: 'SIGNED_OUT' },
    });
  }
  expect(await row()).toEqual(before);
});

test('public reports don’t say who filed or handled them', async () => {
  const { as, change, row } = await setup();
  await change({ removedBy: (await row()).reporterId, mergedBy: (await row()).reporterId });
  const uid = (await row()).reporterId;
  for (const person of ['guest', 'bob'] as const) {
    for (const path of ['/reports', `/reports/${ID}`]) {
      expect(JSON.stringify((await as(person, 'GET', path)).body)).not.toContain(uid);
    }
  }
});

test('the open list leaves out closed and merged reports; “mine” keeps them', async () => {
  const { as, change } = await setup();
  const listed = async (person: 'alice' | 'bob', path: string) =>
    (await as(person, 'GET', path)).body.reports.map((r: { id: string }) => r.id);

  await as('bob', 'POST', '/reports', newReport({ id: 'AY-BEB23456' }));
  expect(await listed('alice', '/reports')).toHaveLength(2);
  expect(await listed('alice', '/reports/mine')).toEqual([ID]);

  for (const fields of [
    { status: 'resolved' },
    { status: 'removed' },
    { status: 'verified', mergedInto: 'AY-BEB23456' },
  ] as const) {
    await change(fields);
    expect(await listed('alice', '/reports')).toEqual(['AY-BEB23456']);
    expect(await listed('alice', '/reports/mine')).toEqual([ID]);
  }
});

test('only its reporters and staff can still open a removed report', async () => {
  const { as, change } = await setup();
  await change({ status: 'removed', statusNote: 'Not a road problem' });
  const open = async (person: 'alice' | 'bob' | 'staff' | 'guest') =>
    (await as(person, 'GET', `/reports/${ID}`)).status;
  expect([await open('alice'), await open('staff')]).toEqual([200, 200]);
  expect([await open('bob'), await open('guest')]).toEqual([404, 404]);
});

test('the reporter can edit their description and danger flag, and nothing else', async () => {
  const { as, row } = await setup();
  const edit = (person: 'alice' | 'bob' | 'staff', body: object) =>
    as(person, 'PATCH', `/reports/${ID}`, body);

  expect(await edit('alice', { description: 'Now two potholes', danger: true })).toMatchObject({
    status: 200,
    body: { description: 'Now two potholes', danger: true },
  });
  expect((await edit('alice', { danger: false })).body.description).toBe('Now two potholes');

  const before = await row();
  for (const field of [
    { status: 'verified' },
    { statusNote: 'Fixed!' },
    { assignedTo: 'alice' },
    { reportCount: 9 },
    { latitude: 14.5995 },
    { mergedInto: 'AY-X' },
    { recurrenceOf: 'AY-X' },
    { title: 'Changed' },
    { description: 'x'.repeat(2001) },
  ]) {
    expect((await edit('alice', field)).status).toBe(400);
  }
  for (const person of ['alice', 'bob'] as const) {
    expect(await edit(person, {})).toMatchObject({
      status: 400,
      body: { message: 'Nothing to change.' },
    });
  }
  expect((await edit('bob', { description: 'Not a pothole' })).status).toBe(403);
  expect((await edit('staff', { description: 'Not a pothole' })).status).toBe(403);
  expect(await row()).toEqual(before);
  expect((await as('alice', 'PATCH', '/reports/AY-GONE', { danger: true })).status).toBe(404);
});

test('nobody can delete a report', async () => {
  const { as } = await setup();
  for (const person of ['alice', 'bob', 'staff'] as const) {
    expect((await as(person, 'DELETE', `/reports/${ID}`)).status).toBe(404);
  }
  expect((await as('guest', 'GET', `/reports/${ID}`)).status).toBe(200);
});

test('joining counts each person once', async () => {
  const { as, db } = await setup();
  expect(await as('bob', 'POST', `/reports/${ID}/join`)).toMatchObject({
    status: 200,
    body: { reportCount: 2, mine: true },
  });
  expect((await as('bob', 'POST', `/reports/${ID}/join`)).body.reportCount).toBe(2);
  expect((await as('alice', 'POST', `/reports/${ID}/join`)).body.reportCount).toBe(2);
  expect(await db.select().from(supporters).where(eq(supporters.saidSame, true))).toHaveLength(1);
  expect((await as('bob', 'GET', '/reports/mine')).body.reports).toMatchObject([{ id: ID }]);
  expect((await as('bob', 'POST', '/reports/AY-GONE/join')).status).toBe(404);
});

test('joining and answering are refused on merged, removed and fixed reports', async () => {
  const { as, change, row } = await setup();
  await as('alice', 'POST', '/reports', newReport({ id: 'AY-GRPUP234' }));
  const join = () => as('bob', 'POST', `/reports/${ID}/join`);
  const confirm = () => as('bob', 'POST', `/reports/${ID}/confirm`, { value: 'fixed' });

  await change({ mergedInto: 'AY-GRPUP234' });
  const merged = { status: 409, body: { code: 'MERGED', mergedInto: 'AY-GRPUP234' } };
  expect(await join()).toMatchObject(merged);
  expect(await confirm()).toMatchObject(merged);

  await change({ mergedInto: null, status: 'removed' });
  expect(await join()).toMatchObject({ status: 409, body: { code: 'REMOVED' } });
  expect(await confirm()).toMatchObject({ status: 409, body: { code: 'REMOVED' } });

  await change({ status: 'resolved' });
  expect(await join()).toMatchObject({ status: 409, body: { code: 'RESOLVED' } });
  expect(await row()).toMatchObject({ reportCount: 1, confirmFixed: 0 });
  // A fixed one can still be answered: that's how staff hear it isn't.
  expect((await confirm()).status).toBe(200);
});

test('each person answers “Is it still there?” once, and only they see their answer', async () => {
  const { as, row, db } = await setup();
  const confirm = (person: 'alice' | 'bob', value: string) =>
    as(person, 'POST', `/reports/${ID}/confirm`, { value });

  expect(await confirm('bob', 'still_there')).toMatchObject({
    status: 200,
    body: { confirmStillThere: 1, confirmFixed: 0, myAnswer: 'still_there' },
  });
  for (const value of ['fixed', 'still_there']) {
    expect(await confirm('bob', value)).toMatchObject({
      status: 409,
      body: { code: 'ALREADY_ANSWERED' },
    });
  }
  expect((await confirm('alice', 'maybe')).status).toBe(400);
  expect((await confirm('alice', 'fixed')).status).toBe(200);
  expect(await row()).toMatchObject({ confirmStillThere: 1, confirmFixed: 1 });
  expect(await db.select().from(confirmations)).toHaveLength(2);

  const answerFor = async (person: 'alice' | 'bob' | 'guest') =>
    (await as(person, 'GET', `/reports/${ID}`)).body.myAnswer;
  expect(await answerFor('bob')).toBe('still_there');
  expect(await answerFor('alice')).toBe('fixed');
  expect(await answerFor('guest')).toBeNull();
});

test('people who reported it can accept a fix, or reopen it with a set note', async () => {
  const { as, change, row } = await setup();
  const answer = (person: 'alice' | 'bob', body: object) =>
    as(person, 'POST', `/reports/${ID}/answer-fix`, body);
  const fixed = {
    status: 'resolved',
    statusNote: 'Filled in',
    awaitingConfirmation: true,
    resolvedAt: new Date(),
  } as const;

  expect((await answer('alice', { fixed: false })).body.code).toBe('NOT_AWAITING_ANSWER');

  await change(fixed);
  expect((await answer('bob', { fixed: false })).status).toBe(403);
  expect((await answer('alice', { fixed: false, statusNote: 'Lazy' })).status).toBe(400);
  expect((await answer('alice', { fixed: true })).status).toBe(200);
  expect(await row()).toMatchObject({
    status: 'resolved',
    statusNote: 'Filled in',
    awaitingConfirmation: false,
    resolvedAt: expect.any(Date),
  });
  expect((await answer('alice', { fixed: false })).status).toBe(409);

  await change({ status: 'received' });
  await as('bob', 'POST', `/reports/${ID}/join`);
  await change(fixed);
  expect((await answer('bob', { fixed: false })).status).toBe(200);
  expect(await row()).toMatchObject({
    status: 'in_progress',
    statusNote: 'Reopened after you said it is still broken',
    awaitingConfirmation: false,
    resolvedAt: null,
  });
});

test('other websites can’t make changes with a signed-in person’s cookie', async () => {
  const { call, signUp, row, as } = await setup();
  const cookie = await signUp('carol@example.com');
  const response = await call('POST', `/api/reports/${ID}/join`, {
    cookie,
    origin: 'https://evil.example',
  });
  expect(response.status).toBe(403);
  expect((await row()).reportCount).toBe(1);

  // The mobile app isn't a website, so it sends no Origin.
  const { app } = await testApi();
  const fromApp = await app.request('/api/reports', { method: 'POST' });
  expect(fromApp.status).toBe(401);
  expect((await as('bob', 'GET', '/reports')).status).toBe(200);
});

test('a broken body gets a JSON error', async () => {
  const { app } = await testApi();
  const { signUp, app: api } = await setup();
  const response = await api.request('/api/reports', {
    method: 'POST',
    headers: { cookie: await signUp('carol@example.com'), 'content-type': 'application/json' },
    body: '{oops',
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: 'BAD_REQUEST' });
  expect((await app.request('/api/reports/AY-GONE')).status).toBe(404);
});
