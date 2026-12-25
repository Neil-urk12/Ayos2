// Duplicate review: merging, unmerging and the other decisions. Includes the cases of the "merging
// duplicates" test in firebase/tests/rules.test.mjs and the dashboard's merge-counts test.
import { and, eq } from 'drizzle-orm';
import { expect, test } from 'vitest';

import {
  duplicateSuggestions,
  imageScores,
  notDuplicateOf,
  reports,
  supporters,
  user,
} from '../src/db/schema.ts';
import { REOPEN_NOTE, type UserRole } from '../src/domain.ts';
import { testApi } from './harness.ts';

const [A, B, C, D] = ['AY-AAAA2345', 'AY-BBBB2345', 'AY-CCCC2345', 'AY-DDDD2345'];
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-26T12:00:00Z');

/** Four reports of road damage by Ana. B is about 111 m north of A and 2.5 days newer. */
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
  const staffId = await idOf('staff@example.com');
  const report = (id: string, extra: Partial<typeof reports.$inferInsert> = {}) => ({
    id,
    reporterId,
    title: 'Road damage on Rizal St',
    category: 'road' as const,
    description: '',
    danger: false,
    street: 'Rizal St',
    area: 'Poblacion',
    latitude: 10.333,
    longitude: 123.896,
    accuracy: 5,
    createdAt: NOW,
    ...extra,
  });
  await api.db
    .insert(reports)
    .values([
      report(A),
      report(B, { latitude: 10.334, createdAt: new Date(NOW.getTime() + 2.5 * DAY) }),
      report(C),
      report(D),
    ]);

  const as = (who: UserRole | 'guest') => (who === 'guest' ? undefined : cookies[who]);
  async function post(path: string, body: unknown, who: UserRole | 'guest' = 'staff') {
    const response = await api.call('POST', `/api/staff/reports/${path}`, {
      cookie: as(who),
      body,
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  }
  const decide = (
    decision: string,
    id: string,
    groupId: string,
    who: UserRole | 'guest' = 'staff',
  ) => post(`${id}/duplicate-decision`, { groupId, decision, combinedScore: 0.82 }, who);
  const merge = (id: string, groupId: string) => decide('confirmed', id, groupId);
  const unmerge = (id: string, groupId: string, who: UserRole | 'guest' = 'staff') =>
    post(`${groupId}/unmerge`, { reportId: id }, who);
  const row = async (id: string) =>
    (await api.db.query.reports.findFirst({ where: eq(reports.id, id) }))!;
  const change = (id: string, fields: Partial<typeof reports.$inferInsert>) =>
    api.db.update(reports).set(fields).where(eq(reports.id, id));
  const suggestion = async (reportId: string, groupId: string) =>
    (
      await api.db
        .select()
        .from(duplicateSuggestions)
        .where(
          and(
            eq(duplicateSuggestions.reportId, reportId),
            eq(duplicateSuggestions.groupId, groupId),
          ),
        )
    )[0];
  const counts = async () =>
    Object.fromEntries((await api.db.select().from(reports)).map((r) => [r.id, r.reportCount]));
  const score = (one: string, other: string, value: number) =>
    api.db.insert(imageScores).values([
      { reportId: one, otherId: other, score: value },
      { reportId: other, otherId: one, score: value },
    ]);
  /** What the dashboard loads, by report id. */
  const list = async () => {
    const response = await api.call('GET', '/api/staff/reports', { cookie: cookies.staff });
    const { reports: all } = (await response.json()) as { reports: Record<string, any>[] };
    return Object.fromEntries(all.map((r) => [r.id, r]));
  };
  /** Everything a refused request must leave alone. */
  const everything = async () => [
    await api.db.select().from(reports),
    await api.db.select().from(duplicateSuggestions),
    await api.db.select().from(notDuplicateOf),
  ];
  return {
    ...api,
    cookies,
    reporterId,
    staffId,
    post,
    decide,
    merge,
    unmerge,
    row,
    change,
    suggestion,
    counts,
    score,
    list,
    everything,
  };
}

test.each(['confirmed', 'rejected', 'recurrence'])(
  'only staff and admins can decide %s',
  async (decision) => {
    const { decide, everything } = await setup();
    const before = await everything();
    expect((await decide(decision, B, A, 'guest')).status).toBe(401);
    expect((await decide(decision, B, A, 'resident')).status).toBe(403);
    expect(await everything()).toEqual(before);
    expect((await decide(decision, B, A, 'staff')).status).toBe(200);
    expect((await decide(decision, D, A, 'admin')).status).toBe(200);
  },
);

test('only staff and admins can unmerge', async () => {
  const { merge, unmerge, everything } = await setup();
  await merge(B, A);
  await merge(C, A);
  const before = await everything();
  expect((await unmerge(B, A, 'guest')).status).toBe(401);
  expect((await unmerge(B, A, 'resident')).status).toBe(403);
  expect(await everything()).toEqual(before);
  expect((await unmerge(B, A, 'staff')).status).toBe(200);
  expect((await unmerge(C, A, 'admin')).status).toBe(200);
});

test('a resident can’t set the staff fields on their own report', async () => {
  const { call, cookies, everything } = await setup();
  const before = await everything();
  for (const body of [{ mergedInto: A }, { notDuplicateOf: [A] }, { recurrenceOf: A }]) {
    const response = await call('PATCH', `/api/reports/${B}`, { cookie: cookies.resident, body });
    expect(response.status).toBe(400);
  }
  expect(await everything()).toEqual(before);
});

test.each([
  {},
  { groupId: A, decision: 'confirmed' },
  { groupId: A, decision: 'skipped', combinedScore: 0.8 },
  { groupId: A, decision: 'confirmed', combinedScore: 1.2 },
  { groupId: A, decision: 'confirmed', combinedScore: 0.8, imageSimilarity: 1 },
  { groupId: B, decision: 'confirmed', combinedScore: 0.8 },
  { groupId: B, decision: 'rejected', combinedScore: 0.8 },
])('a decision refuses %j', async (body) => {
  const { post, everything } = await setup();
  const before = await everything();
  expect((await post(`${B}/duplicate-decision`, body)).status).toBe(400);
  expect(await everything()).toEqual(before);
});

test.each(['confirmed', 'rejected', 'recurrence'])(
  '%s is refused on a missing, merged or removed report, on either side',
  async (decision) => {
    const { decide, merge, change, everything } = await setup();
    await merge(C, A);
    await change(D, { status: 'removed' });
    const before = await everything();
    for (const [id, groupId] of [
      [B, 'AY-GONE2345'],
      ['AY-GONE2345', B],
    ]) {
      expect((await decide(decision, id, groupId)).status).toBe(404);
    }
    for (const [id, groupId] of [
      [B, C],
      [C, B],
    ]) {
      expect(await decide(decision, id, groupId)).toMatchObject({
        status: 409,
        body: { code: 'MERGED', mergedInto: A },
      });
    }
    for (const [id, groupId] of [
      [B, D],
      [D, B],
    ]) {
      expect(await decide(decision, id, groupId)).toMatchObject({
        status: 409,
        body: { code: 'REMOVED' },
      });
    }
    expect(await everything()).toEqual(before);
  },
);

test('a resolved report can’t be merged, or merged into', async () => {
  const { merge, decide, change, everything } = await setup();
  await change(A, { status: 'resolved', resolvedAt: NOW, awaitingConfirmation: true });
  const before = await everything();
  const refused = { status: 409, body: { code: 'RESOLVED' } };
  expect(await merge(B, A)).toMatchObject(refused);
  expect(await merge(A, B)).toMatchObject(refused);
  expect(await everything()).toEqual(before);
  // It came back instead.
  expect((await decide('recurrence', B, A)).status).toBe(200);
});

test('merging copies what residents should see, and saves what the report had', async () => {
  const { merge, change, row, staffId } = await setup();
  const [verified, own] = [new Date(NOW.getTime() + DAY), new Date(NOW.getTime() + 2 * DAY)];
  await change(A, {
    status: 'in_progress',
    statusNote: 'Crew is on the way',
    assignedTo: 'Roads team',
    verifiedAt: verified,
  });
  await change(B, { status: 'verified', statusNote: 'Thanks', verifiedAt: own, reportCount: 2 });
  await change(A, { confirmFixed: 3, fixReviewedCount: 2 });
  await change(B, { confirmFixed: 2, fixReviewedCount: 1 });

  const { status, body } = await merge(B, A);
  expect(status).toBe(200);
  expect(body.reports.map((r: { id: string }) => r.id)).toEqual([A, B]);
  expect(await row(B)).toMatchObject({
    mergedInto: A,
    mergeScore: 0.82,
    mergedBy: staffId,
    mergedAt: expect.any(Date),
    status: 'in_progress',
    statusNote: 'Crew is on the way',
    assignedTo: 'Roads team',
    // Never the group's: it would change the time-to-verify figure.
    verifiedAt: own,
    reportCount: 2,
    confirmFixed: 2,
    fixReviewedCount: 1,
    preMerge: {
      status: 'verified',
      statusNote: 'Thanks',
      verifiedAt: own.getTime(),
      assignedTo: null,
    },
  });
  expect(await row(A)).toMatchObject({
    reportCount: 3,
    verifiedAt: verified,
    confirmFixed: 3,
    fixReviewedCount: 2,
  });
});

test('merging into a group without a note or a team keeps the report’s own', async () => {
  const { merge, change, row } = await setup();
  await change(B, { statusNote: 'Thanks', assignedTo: 'Roads team' });
  await merge(B, A);
  expect(await row(B)).toMatchObject({ statusNote: 'Thanks', assignedTo: 'Roads team' });
});

test('a report merged with its own merged reports isn’t counted twice', async () => {
  const { merge, unmerge, change, counts, row } = await setup();
  await change(B, { status: 'verified' });
  await merge(C, B);
  await merge(D, B);
  // One reporter reopened C's copy after a fix; another still has theirs to answer.
  await change(D, { status: 'resolved', resolvedAt: NOW, awaitingConfirmation: true });
  const own = await row(C);
  await change(A, { status: 'in_progress', statusNote: 'Crew is on the way' });
  expect(await counts()).toEqual({ [A]: 1, [B]: 3, [C]: 1, [D]: 1 });

  const { body } = await merge(B, A);
  expect(body.reports.map((r: { id: string }) => r.id).sort()).toEqual([A, B, C, D]);
  expect(await counts()).toEqual({ [A]: 4, [B]: 1, [C]: 1, [D]: 1 });
  expect(await row(C)).toMatchObject({
    mergedInto: A,
    status: 'in_progress',
    statusNote: 'Crew is on the way',
    preMerge: own.preMerge,
    mergedAt: own.mergedAt,
  });
  expect(await row(D)).toMatchObject({
    mergedInto: A,
    status: 'in_progress',
    resolvedAt: null,
    awaitingConfirmation: false,
  });

  // Only B leaves; the others stay until they're unmerged too, each as it first was.
  await unmerge(B, A);
  expect(await counts()).toEqual({ [A]: 3, [B]: 1, [C]: 1, [D]: 1 });
  expect(await row(B)).toMatchObject({ mergedInto: null, status: 'verified' });
  expect((await row(C)).mergedInto).toBe(A);
  expect(await unmerge(C, B)).toMatchObject({ status: 409, body: { code: 'NOT_MERGED' } });
  await unmerge(C, A);
  await unmerge(D, A);
  expect(await counts()).toEqual({ [A]: 1, [B]: 1, [C]: 1, [D]: 1 });
  expect(await row(C)).toMatchObject({ mergedInto: null, status: 'received', statusNote: null });
});

test('unmerging puts back exactly what the report had', async () => {
  const { merge, unmerge, change, row, db } = await setup();
  await change(A, { status: 'verified', statusNote: 'We’ll look at it', assignedTo: 'Roads team' });
  await change(B, { reportCount: 2, confirmFixed: 1, statusNote: 'Thanks' });
  const updatedAt = expect.any(Date);
  const before = [
    { ...(await row(A)), updatedAt },
    { ...(await row(B)), updatedAt },
  ];
  await merge(B, A);
  const { status, body } = await unmerge(B, A);
  expect(status).toBe(200);
  expect(body.reports.map((r: { id: string }) => r.id)).toEqual([A, B]);
  expect([await row(A), await row(B)]).toEqual(before);
  expect(await db.select().from(notDuplicateOf)).toEqual([{ reportId: B, groupId: A }]);
});

test.each([
  ['status', { status: 'resolved' }],
  ['remove', { reason: 'Not a road problem' }],
])('unmerging works after the group’s %s', async (action, body) => {
  const { merge, unmerge, change, post, row } = await setup();
  const own = new Date(NOW.getTime() + DAY);
  await change(B, { status: 'verified', verifiedAt: own, statusNote: 'Thanks' });
  const before = { ...(await row(B)), updatedAt: expect.any(Date) };
  await merge(B, A);
  // Two more people joined the group, and staff changed it.
  await change(A, { reportCount: 4 });
  expect((await post(`${A}/${action}`, body)).status).toBe(200);
  const group = await row(A);
  await unmerge(B, A);
  expect(await row(B)).toEqual(before);
  expect(await row(A)).toEqual({ ...group, reportCount: 3, updatedAt: expect.any(Date) });
});

test('a report verified only as part of the group isn’t verified after unmerging', async () => {
  const { merge, unmerge, post, row } = await setup();
  await merge(B, A);
  await post(`${A}/status`, { status: 'verified' });
  expect((await row(B)).verifiedAt).not.toBeNull();
  await unmerge(B, A);
  expect(await row(B)).toMatchObject({ status: 'received', verifiedAt: null });
  expect((await row(A)).verifiedAt).not.toBeNull();
});

test('unmerging a second time is refused, and takes nothing off the count', async () => {
  const { merge, unmerge, counts, everything } = await setup();
  await merge(B, A);
  await merge(C, A);
  await unmerge(B, A);
  const before = await everything();
  expect(await unmerge(B, A)).toMatchObject({ status: 409, body: { code: 'NOT_MERGED' } });
  expect((await unmerge('AY-GONE2345', A)).status).toBe(404);
  expect(await everything()).toEqual(before);
  expect((await counts())[A]).toBe(2);
});

test('a decision is saved with its evidence', async () => {
  const { decide, score, merge, suggestion, staffId, list, row } = await setup();
  await merge(C, A);
  // C's photo is the group's most similar one. D's isn't in the group.
  await score(B, A, 0.4);
  await score(B, C, 0.9);
  await score(B, D, 1);
  const { body } = await decide('rejected', B, A);
  expect(body.reports).toEqual([]);
  expect(await suggestion(B, A)).toEqual({
    reportId: B,
    groupId: A,
    decision: 'rejected',
    unmerged: false,
    imageSimilarity: 0.9,
    distanceMetres: 111,
    timeGapDays: 2,
    combinedScore: 0.82,
    reviewedBy: staffId,
    reviewedAt: expect.any(Date),
  });
  expect((await list())[B].notDuplicateOf).toEqual([A]);

  // Without photos there's no similarity.
  await decide('recurrence', D, A);
  expect(await suggestion(D, A)).toMatchObject({ decision: 'recurrence', imageSimilarity: null });
  expect(await row(D)).toMatchObject({ recurrenceOf: A, mergedInto: null, status: 'received' });
});

test('making the same decision again replaces the evidence', async () => {
  const { decide, score, change, suggestion, post, db } = await setup();
  await decide('recurrence', B, A);
  await score(B, A, 0.9);
  await change(B, { latitude: 10.333, createdAt: new Date(NOW.getTime() - 3 * DAY) });
  const body = { groupId: A, decision: 'recurrence', combinedScore: 0.5 };
  const admin = await db.query.user.findFirst({ where: eq(user.email, 'admin@example.com') });
  expect((await post(`${B}/duplicate-decision`, body, 'admin')).status).toBe(200);
  expect(await suggestion(B, A)).toEqual({
    reportId: B,
    groupId: A,
    decision: 'recurrence',
    unmerged: false,
    imageSimilarity: 0.9,
    distanceMetres: 0,
    // Never negative, though B is the older one now.
    timeGapDays: 3,
    combinedScore: 0.5,
    reviewedBy: admin!.id,
    reviewedAt: expect.any(Date),
  });
});

test('a colleague’s earlier decision on the same pair isn’t undone', async () => {
  const { decide, merge, unmerge, everything, queue } = await setup();
  await decide('rejected', B, A);
  await decide('recurrence', C, A);
  await merge(D, A);
  await unmerge(D, A);
  const before = await everything();
  queue.sent.length = 0;
  const reviewed = (message: string) => ({ status: 409, body: { code: 'REVIEWED', message } });
  for (const id of [B, D]) {
    for (const decision of ['confirmed', 'recurrence']) {
      expect(await decide(decision, id, A)).toMatchObject(
        reviewed(`${id} has already been marked as not a duplicate of ${A}.`),
      );
    }
  }
  for (const [decision, groupId] of [
    ['confirmed', A],
    ['rejected', A],
    // It can only be a recurrence of one group.
    ['recurrence', B],
  ]) {
    expect(await decide(decision, C, groupId)).toMatchObject(
      reviewed(`${C} has already been marked as a recurrence of ${A}.`),
    );
  }
  expect(await everything()).toEqual(before);
  expect(queue.sent).toEqual([]);
});

test('a report can be a recurrence of one group and a duplicate of another', async () => {
  const { decide, merge, unmerge, row } = await setup();
  await decide('recurrence', B, A);
  expect((await decide('rejected', B, C)).status).toBe(200);
  await merge(B, D);
  await unmerge(B, D);
  expect((await row(B)).recurrenceOf).toBe(A);
});

test('making the same decision again changes nothing, and works', async () => {
  const { decide, merge, row, counts, everything, queue } = await setup();
  await merge(B, A);
  const before = await everything();
  queue.sent.length = 0;
  expect(await merge(B, A)).toEqual({ status: 200, body: { reports: [] } });
  expect(await everything()).toEqual(before);
  expect(queue.sent).toEqual([]);
  expect((await counts())[A]).toBe(2);

  await decide('rejected', C, A);
  expect(await decide('rejected', C, A)).toEqual({ status: 200, body: { reports: [] } });
  await decide('recurrence', D, A);
  expect(await decide('recurrence', D, A)).toMatchObject({
    status: 200,
    body: { reports: [{ id: D, recurrenceOf: A }] },
  });
  expect((await row(D)).recurrenceOf).toBe(A);
});

test('a group’s reopening note isn’t copied to reports merged into it', async () => {
  const { merge, change, row } = await setup();
  await change(B, { statusNote: 'Thanks' });
  await merge(C, B);
  await change(A, { status: 'in_progress', statusNote: REOPEN_NOTE });
  await merge(B, A);
  expect(await row(B)).toMatchObject({ status: 'in_progress', statusNote: 'Thanks' });
  expect(await row(C)).toMatchObject({ status: 'in_progress', statusNote: 'Thanks' });
});

test('unmerging turns the decision into a rejection, and keeps its evidence', async () => {
  const { merge, unmerge, score, suggestion, db } = await setup();
  const admin = await db.query.user.findFirst({ where: eq(user.email, 'admin@example.com') });
  await score(B, A, 0.9);
  await merge(B, A);
  const confirmed = await suggestion(B, A);
  expect(confirmed).toMatchObject({ decision: 'confirmed', unmerged: false, imageSimilarity: 0.9 });
  await unmerge(B, A, 'admin');
  expect(await suggestion(B, A)).toEqual({
    ...confirmed,
    decision: 'rejected',
    unmerged: true,
    reviewedBy: admin!.id,
    reviewedAt: expect.any(Date),
  });
});

test('staff get each report’s best score with every group, whatever is merged', async () => {
  const { merge, unmerge, score, list } = await setup();
  await score(D, A, 0.4);
  await score(D, B, 0.9);
  await score(D, C, 0.2);
  await score(A, B, 0.7);
  const scores = async (id: string) => (await list())[id].imageScores;
  expect(await scores(D)).toEqual({ [A]: 0.4, [B]: 0.9, [C]: 0.2 });
  await merge(B, A);
  expect(await scores(D)).toEqual({ [A]: 0.9, [C]: 0.2 });
  // Not with its own group, and not for a merged report: neither is suggested anything.
  expect(await scores(A)).toEqual({ [D]: 0.4 });
  expect(await scores(B)).toEqual({});
  await unmerge(B, A);
  expect(await scores(D)).toEqual({ [A]: 0.4, [B]: 0.9, [C]: 0.2 });
});

test('a rejection counts for the group it’s in now', async () => {
  const { decide, merge, unmerge, list } = await setup();
  const rejected = async (id: string) => (await list())[id].notDuplicateOf;
  await decide('rejected', D, A);
  await decide('rejected', D, B);
  await merge(A, B);
  expect(await rejected(D)).toEqual([B]);
  await merge(B, C);
  expect(await rejected(D)).toEqual([C]);
  expect(await merge(D, C)).toMatchObject({ status: 409, body: { code: 'REVIEWED' } });
  await unmerge(A, C);
  expect((await rejected(D)).sort()).toEqual([A, C]);
  // Never the report itself.
  await merge(A, D);
  expect(await rejected(D)).toEqual([C]);
});

test('only reports that can be suggested a match get scores and rejections', async () => {
  const { decide, change, score, list } = await setup();
  await score(B, A, 0.9);
  await decide('rejected', B, A);
  const given = async () => {
    const { imageScores, notDuplicateOf } = (await list())[B];
    return { imageScores, notDuplicateOf };
  };
  const all = { imageScores: { [A]: 0.9 }, notDuplicateOf: [A] };
  const none = { imageScores: {}, notDuplicateOf: [] };
  expect(await given()).toEqual(all);
  for (const status of ['resolved', 'removed'] as const) {
    await change(B, { status });
    expect(await given()).toEqual(none);
  }
  await change(B, { status: 'in_progress' });
  expect(await given()).toEqual(all);
  await change(B, { recurrenceOf: C });
  expect(await given()).toEqual(none);
});

test('staff see who merged a report', async () => {
  const { merge, list, staffId, db } = await setup();
  await db.update(user).set({ name: 'Ben Reyes' }).where(eq(user.id, staffId));
  await merge(B, A);
  const all = await list();
  expect(all[B]).toMatchObject({ mergedBy: staffId, mergedByName: 'Ben Reyes', mergeScore: 0.82 });
  expect(all[A].mergedByName).toBeNull();
});

test('a merged report shows residents when its group was verified, but not the staff fields', async () => {
  const { merge, change, call, cookies, list, score, db, reporterId } = await setup();
  const [verified, own] = [new Date(NOW.getTime() + DAY), new Date(NOW.getTime() + 2 * DAY)];
  await change(A, { status: 'verified', verifiedAt: verified });
  await score(B, C, 0.5);
  await db.insert(supporters).values({ reportId: B, userId: reporterId });
  await merge(B, A);
  const get = async (path: string) => {
    const response = await call('GET', `/api/reports${path}`, { cookie: cookies.resident });
    return (await response.json()) as Record<string, any>;
  };
  expect((await get(`/${B}`)).verifiedAt).toBe(verified.toISOString());
  const mine = (await get('/mine')).reports as Record<string, any>[];
  expect(mine.find((r) => r.id === B)!.verifiedAt).toBe(verified.toISOString());
  expect((await list())[B].verifiedAt).toBeNull();
  // Before the group was verified, its own date counts.
  await change(A, { verifiedAt: null });
  await change(B, { verifiedAt: own });
  expect((await get(`/${B}`)).verifiedAt).toBe(own.toISOString());

  for (const report of [await get(`/${B}`), ...mine, ...(await get('')).reports]) {
    for (const field of ['mergedBy', 'mergedByName', 'mergeScore', 'preMerge', 'recurrenceOf']) {
      expect(report).not.toHaveProperty(field);
    }
    expect(report).not.toHaveProperty('imageScores');
    expect(report).not.toHaveProperty('notDuplicateOf');
  }
});
