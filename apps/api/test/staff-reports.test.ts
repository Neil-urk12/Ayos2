// The staff queue: who may use it, and what each change does to a group and its merged reports.
import { eq } from 'drizzle-orm';
import { expect, test } from 'vitest';

import { reports, user } from '../src/db/schema.ts';
import type { UserRole } from '../src/domain.ts';
import { testApi } from './harness.ts';

const LEAD = 'AY-LEAD2345';
const CHILD = 'AY-CHILD234';
const OTHER = 'AY-THER2345';

/** A group of two reports by residents, and one report outside it. */
async function setup() {
  const api = await testApi();
  const cookies = {
    resident: await api.signUp('ana@example.com'),
    staff: await api.signUp('staff@example.com', 'staff'),
    admin: await api.signUp('admin@example.com', 'admin'),
  } satisfies Record<UserRole, string>;
  const idOf = async (email: string) =>
    (await api.db.query.user.findFirst({ where: eq(user.email, email) }))!.id;
  const reporterId = await idOf('ana@example.com');

  const report = (id: string, extra: Partial<typeof reports.$inferInsert> = {}) => ({
    id,
    reporterId,
    title: 'Road damage on Rizal St',
    category: 'road' as const,
    description: '',
    danger: false,
    street: 'Rizal St',
    area: 'Poblacion',
    latitude: 10.33,
    longitude: 123.89,
    accuracy: 5,
    ...extra,
  });
  await api.db
    .insert(reports)
    .values([report(LEAD, { reportCount: 2, statusNote: 'We’ll look at it' }), report(OTHER)]);
  await api.db.insert(reports).values(report(CHILD, { mergedInto: LEAD, statusNote: 'Thanks' }));

  async function act(path: string, body?: unknown, as: UserRole | 'guest' = 'staff') {
    const response = await api.call('POST', `/api/staff/reports/${path}`, {
      cookie: as === 'guest' ? undefined : cookies[as],
      body,
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  }
  const row = async (id: string) =>
    (await api.db.query.reports.findFirst({ where: eq(reports.id, id) }))!;
  const change = (id: string, fields: Partial<typeof reports.$inferInsert>) =>
    api.db.update(reports).set(fields).where(eq(reports.id, id));
  return { ...api, cookies, act, row, change, idOf };
}

const actions = [
  ['photos-checked', undefined],
  ['status', { status: 'verified' }],
  ['severity', { severity: 4 }],
  ['note', { note: 'Crew is on the way' }],
  ['remove', { reason: 'Not a road problem' }],
  ['restore', undefined],
  ['keep-open', { seen: 0 }],
] as const;

test.each(actions)('only staff and admins can use %s', async (action, body) => {
  const { act, db } = await setup();
  const before = await db.select().from(reports);
  expect((await act(`${LEAD}/${action}`, body, 'guest')).status).toBe(401);
  expect((await act(`${LEAD}/${action}`, body, 'resident')).status).toBe(403);
  expect(await db.select().from(reports)).toEqual(before);
  expect((await act(`${LEAD}/${action}`, body, 'staff')).status).toBe(200);
  expect((await act(`${LEAD}/${action}`, body, 'admin')).status).toBe(200);
});

test.each(actions)('%s is refused on a missing or merged report', async (action, body) => {
  const { act, db } = await setup();
  const before = await db.select().from(reports);
  expect((await act(`AY-GONE/${action}`, body)).status).toBe(404);
  expect(await act(`${CHILD}/${action}`, body)).toMatchObject({
    status: 409,
    body: { code: 'MERGED', mergedInto: LEAD },
  });
  expect(await db.select().from(reports)).toEqual(before);
});

test.each([
  ['status', { status: 'removed' }],
  ['status', { status: 'lost' }],
  ['severity', { severity: 6 }],
  ['severity', { severity: 2.5 }],
  ['note', { note: '  ' }],
  ['note', { note: 'x'.repeat(2001) }],
  ['remove', { reason: '' }],
  ['remove', {}],
  ['keep-open', { seen: -1 }],
])('%s refuses %j', async (action, body) => {
  const { act, row } = await setup();
  const before = await row(LEAD);
  expect((await act(`${LEAD}/${action}`, body)).status).toBe(400);
  expect(await row(LEAD)).toEqual(before);
});

test('staff see every report, with who filed it; residents can’t', async () => {
  const { call, cookies, change } = await setup();
  await change(OTHER, { status: 'removed' });
  const list = (cookie?: string) => call('GET', '/api/staff/reports', { cookie });
  const { reports: all } = (await (await list(cookies.staff)).json()) as { reports: object[] };
  expect(all).toHaveLength(3);
  expect(all[0]).toHaveProperty('reporterId');
  expect((await list(cookies.resident)).status).toBe(403);
  expect((await list()).status).toBe(401);
});

test('a status goes to the whole group and nothing else', async () => {
  const { act, row } = await setup();
  const other = await row(OTHER);
  const { body } = await act(`${LEAD}/status`, { status: 'in_progress' });
  expect(body.reports.map((r: { id: string }) => r.id).toSorted()).toEqual([CHILD, LEAD]);
  for (const id of [LEAD, CHILD]) {
    expect(await row(id)).toMatchObject({ status: 'in_progress', verifiedAt: expect.any(Date) });
  }
  expect(await row(LEAD)).toMatchObject({ statusNote: 'We’ll look at it' });
  expect(await row(CHILD)).toMatchObject({ statusNote: 'Thanks' });
  expect(await row(OTHER)).toEqual(other);
});

test('verifying is timed once, and not for reports merged into a verified group', async () => {
  const { act, row, change } = await setup();
  const own = new Date('2026-12-01T08:00:00Z');
  await change(CHILD, { verifiedAt: own });
  await act(`${LEAD}/status`, { status: 'verified' });
  const first = (await row(LEAD)).verifiedAt;
  expect(Date.now() - first!.getTime()).toBeLessThan(60_000);
  expect((await row(CHILD)).verifiedAt).toEqual(own);

  await change(LEAD, { verifiedAt: own });
  await change(CHILD, { verifiedAt: null });
  await act(`${LEAD}/status`, { status: 'in_progress' });
  expect((await row(LEAD)).verifiedAt).toEqual(own);
  expect((await row(CHILD)).verifiedAt).toBeNull();
});

test('resolving asks reporters to confirm, and going back takes that away', async () => {
  const { act, row, change } = await setup();
  await change(LEAD, { confirmFixed: 3 });
  await change(CHILD, { confirmFixed: 2 });
  await act(`${LEAD}/status`, { status: 'resolved' });
  for (const id of [LEAD, CHILD]) {
    expect(await row(id)).toMatchObject({
      status: 'resolved',
      awaitingConfirmation: true,
      resolvedAt: expect.any(Date),
      verifiedAt: expect.any(Date),
    });
  }
  expect((await row(LEAD)).fixReviewedCount).toBe(3);
  // Staff never saw the merged report's own answers.
  expect((await row(CHILD)).fixReviewedCount).toBe(0);

  await act(`${LEAD}/status`, { status: 'in_progress' });
  expect(await row(CHILD)).toMatchObject({ awaitingConfirmation: false, resolvedAt: null });
});

test('severity is set on the lead only', async () => {
  const { act, row } = await setup();
  await act(`${LEAD}/severity`, { severity: 4 });
  expect((await row(LEAD)).severity).toBe(4);
  expect((await row(CHILD)).severity).toBeNull();
});

test('an update reaches every reporter in the group', async () => {
  const { act, row } = await setup();
  await act(`${LEAD}/note`, { note: ' Crew is on the way ' });
  expect((await row(LEAD)).statusNote).toBe('Crew is on the way');
  expect((await row(CHILD)).statusNote).toBe('Crew is on the way');
});

test('removing and restoring gives each report back its own status and note', async () => {
  const { act, row, change, idOf } = await setup();
  // The child was reopened by its reporter, so the two differ.
  await change(LEAD, { status: 'resolved' });
  await change(CHILD, { status: 'in_progress', statusNote: null });

  await act(`${LEAD}/remove`, { reason: 'Spam' });
  await act(`${LEAD}/remove`, { reason: 'Really spam' });
  const removedBy = await idOf('staff@example.com');
  for (const id of [LEAD, CHILD]) {
    expect(await row(id)).toMatchObject({ status: 'removed', statusNote: 'Spam', removedBy });
  }

  await act(`${LEAD}/restore`);
  const restored = { preRemoval: null, removedBy: null };
  expect(await row(LEAD)).toMatchObject({
    ...restored,
    status: 'resolved',
    statusNote: 'We’ll look at it',
  });
  expect(await row(CHILD)).toMatchObject({ ...restored, status: 'in_progress', statusNote: null });
});

test('setting a status on a removed group also puts the notes back', async () => {
  const { act, row } = await setup();
  await act(`${LEAD}/remove`, { reason: 'Spam' });
  await act(`${LEAD}/status`, { status: 'verified', removed: true });
  expect(await row(LEAD)).toMatchObject({
    status: 'verified',
    statusNote: 'We’ll look at it',
    preRemoval: null,
    removedBy: null,
  });
  expect((await row(CHILD)).statusNote).toBe('Thanks');
});

test('the reason for a removal can be changed, and goes when the report is restored', async () => {
  const { act, row } = await setup();
  await act(`${LEAD}/remove`, { reason: 'Spam' });
  await act(`${LEAD}/note`, { note: 'Private road', removed: true });
  for (const id of [LEAD, CHILD]) {
    expect(await row(id)).toMatchObject({ status: 'removed', statusNote: 'Private road' });
  }
  await act(`${LEAD}/restore`);
  expect((await row(LEAD)).statusNote).toBe('We’ll look at it');
});

test.each([
  ['status', { status: 'verified' }],
  ['note', { note: 'Crew is on the way' }],
])('%s is refused if the page doesn’t show a removal or restoring yet', async (action, body) => {
  const { act, db, queue } = await setup();
  const refused = async (removed: boolean | undefined, code: string) => {
    const before = await db.select().from(reports);
    queue.sent.length = 0;
    expect(await act(`${LEAD}/${action}`, { ...body, removed })).toMatchObject({
      status: 409,
      body: { code, message: expect.stringContaining(LEAD) },
    });
    expect(await db.select().from(reports)).toEqual(before);
    expect(queue.sent).toEqual([]);
  };
  await refused(true, 'NOT_REMOVED');
  await act(`${LEAD}/remove`, { reason: 'Spam' });
  await refused(false, 'REMOVED');
  await refused(undefined, 'REMOVED');
  await act(`${LEAD}/restore`);
  await refused(true, 'NOT_REMOVED');
});

test('restoring leaves reports that weren’t removed alone', async () => {
  const { act, row } = await setup();
  const before = await row(LEAD);
  expect((await act(`${LEAD}/restore`)).status).toBe(200);
  expect(await row(LEAD)).toEqual(before);
});

test('a removed report with no saved status is restored as received', async () => {
  const { act, row, change } = await setup();
  await act(`${LEAD}/remove`, { reason: 'Spam' });
  await change(CHILD, { preRemoval: null });
  expect((await act(`${LEAD}/restore`)).status).toBe(200);
  expect(await row(CHILD)).toMatchObject({ status: 'received', statusNote: null });
});

test('keeping an issue open reviews only the “Looks fixed” answers staff saw', async () => {
  const { act, row, change } = await setup();
  await change(LEAD, { confirmFixed: 3 });
  await act(`${LEAD}/keep-open`, { seen: 2 });
  expect((await row(LEAD)).fixReviewedCount).toBe(2);
  await act(`${LEAD}/keep-open`, { seen: 99 });
  expect((await row(LEAD)).fixReviewedCount).toBe(3);
  // From a page that hasn't caught up.
  await act(`${LEAD}/keep-open`, { seen: 1 });
  expect((await row(LEAD)).fixReviewedCount).toBe(3);
});

test('checking the photos by eye clears failed and timed-out checks only', async () => {
  const { act, row, change, idOf } = await setup();
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const flags = async () => {
    const { reports: group } = (await act(`${LEAD}/photos-checked`)).body;
    return group.map((report: { analysisStatus: string }) => report.analysisStatus);
  };
  await change(LEAD, { analysisStatus: 'failed', analysisError: 'Couldn’t analyse the photo' });
  // Still running.
  await change(CHILD, { analysisStatus: 'pending', analysisUpdatedAt: minutesAgo(4) });
  await change(OTHER, { analysisStatus: 'failed' });
  expect((await flags()).sort()).toEqual(['checked', 'pending']);
  expect(await row(LEAD)).toMatchObject({
    analysisStatus: 'checked',
    analysisCheckedBy: await idOf('staff@example.com'),
  });
  expect((await row(LEAD)).analysisUpdatedAt!.getTime()).toBeGreaterThan(minutesAgo(1).getTime());
  expect((await row(CHILD)).analysisCheckedBy).toBeNull();
  expect((await row(OTHER)).analysisStatus).toBe('failed');

  await change(CHILD, { analysisUpdatedAt: minutesAgo(6) });
  expect(await flags()).toEqual(['checked', 'checked']);
  await change(LEAD, { analysisStatus: 'done' });
  expect((await flags()).sort()).toEqual(['checked', 'done']);
});
