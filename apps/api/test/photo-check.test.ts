// The photo check (FR-15): what starts it, which groups it compares, and what happens when it fails
// or is delivered twice. Includes the distance and settings cases from functions/tests/test_logic.py.
import { eq } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';

import { embeddings, imageScores, photos, reports, settings, user } from '../src/db/schema.ts';
import { distanceMeters } from '../src/distance.ts';
import { embedPhoto, fromBlob, similarity, toBlob, type Ai } from '../src/embedding.ts';
import { runJobs } from '../src/jobs.ts';
import { DEFAULT_PRIORITY_SETTINGS, duplicateLimits } from '../src/settings.ts';
import { fakeAi, jpeg, testApi } from './harness.ts';

const ID = 'AY-NEWER234';
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-26T12:00:00Z');
/** About 22 m north, and about 44 m north. */
const NEAR = { latitude: 10.3332 };
const FAR = { latitude: 10.3334 };

/** Alice's new report, without photos yet. `group` adds an older report with a photo vector. */
async function setup() {
  const api = await testApi();
  const cookie = await api.signUp('alice@example.com');
  const alice = (await api.db.query.user.findFirst({ where: eq(user.email, 'alice@example.com') }))!
    .id;
  const add = async (id: string, extra: Partial<typeof reports.$inferInsert> = {}) => {
    await api.db.insert(reports).values({
      id,
      reporterId: alice,
      title: 'Road damage on Rizal St',
      category: 'road',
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
  };
  const group = async (
    id: string,
    vector: number[] | null,
    extra: Partial<typeof reports.$inferInsert> = {},
  ) => {
    await add(id, { createdAt: new Date(NOW.getTime() - DAY), ...extra });
    if (!vector) return;
    const full = await embedPhoto(
      fakeAi(() => vector),
      jpeg(),
    );
    await api.db
      .insert(embeddings)
      .values({ reportId: id, vector: toBlob(full), model: '@cf/google/embeddinggemma-2' });
  };
  await add(ID);
  await api.call('POST', `/api/reports/${ID}/join`, { cookie });
  const upload = (position = 0, as = cookie) =>
    api.call('PUT', `/api/reports/${ID}/photos/${position}`, { cookie: as, body: jpeg('new') });
  const row = async () => (await api.db.query.reports.findFirst({ where: eq(reports.id, ID) }))!;
  /** What the report scored with each other report. Every pair is saved both ways round. */
  const scores = async () => {
    const pairs = await api.db.select().from(imageScores);
    const from = pairs.filter((pair) => pair.reportId === ID);
    const to = pairs.filter((pair) => pair.otherId === ID);
    const result = Object.fromEntries(from.map((pair) => [pair.otherId, pair.score]));
    expect(Object.fromEntries(to.map((pair) => [pair.reportId, pair.score]))).toEqual(result);
    expect(pairs).toHaveLength(from.length + to.length);
    return result;
  };
  /** Delivers the last job, to an AI that sees [1, 0] unless told otherwise. */
  const deliver = (ai: Ai = fakeAi(() => [1, 0]), attempts = 1) =>
    api.queue.deliver(
      api.queue.sent.at(-1)!,
      { db: api.db, files: api.bucket.files, ai },
      attempts,
    );
  return { ...api, cookie, alice, group, upload, row, scores, deliver };
}

const failingAi: Ai = { run: () => Promise.reject(new Error('The AI is down')) };
const muteErrors = () => vi.spyOn(console, 'error').mockImplementation(() => {});

test('only the reporter’s first photo starts the check', async () => {
  const { call, signUp, queue, upload, row, db } = await setup();
  const bob = await signUp('bob@example.com');
  await call('POST', `/api/reports/${ID}/join`, { cookie: bob });
  expect((await upload(0, bob)).status).toBe(201);
  expect((await upload(1)).status).toBe(201);
  expect(queue.sent).toEqual([]);
  expect((await row()).analysisStatus).toBeNull();

  const { id: photoId } = (await (await upload(0)).json()) as { id: string };
  expect(queue.sent).toEqual([{ type: 'check-photo', reportId: ID, photoId }]);
  // Pending first, so that a check that never runs is seen to time out.
  expect(await row()).toMatchObject({
    analysisStatus: 'pending',
    analysisUpdatedAt: expect.any(Date),
  });
  expect(await db.select().from(photos)).toHaveLength(3);
});

test('scores every photo in the nearby groups', async () => {
  const { group, upload, deliver, row, scores, db } = await setup();
  await group('AY-SAME2345', [1, 0]);
  await group('AY-HALF2345', [1, 1], NEAR);
  await group('AY-NEVER234', [0, 1]);
  // Below zero counts as nothing alike.
  await group('AY-PPST2345', [-1, 0]);
  await group('AY-LEAD2345', [0, 1]);
  await group('AY-CHILD234', [2, 0], { mergedInto: 'AY-LEAD2345' });

  await upload();
  expect(await deliver()).toBe('done');
  expect(await scores()).toEqual({
    'AY-SAME2345': 1,
    'AY-HALF2345': 0.7071,
    'AY-NEVER234': 0,
    'AY-PPST2345': 0,
    'AY-LEAD2345': 0,
    'AY-CHILD234': 1,
  });
  expect(await row()).toMatchObject({ analysisStatus: 'done', analysisError: null });
  const saved = await db.query.embeddings.findFirst({ where: eq(embeddings.reportId, ID) });
  expect(fromBlob(saved!.vector).slice(0, 2)).toEqual(new Float32Array([1, 0]));
});

test('leaves out groups that can’t be duplicates', async () => {
  const { group, upload, deliver, scores, row } = await setup();
  await group('AY-FAR23456', [1, 0], FAR);
  await group('AY-DRAYN234', [1, 0], { category: 'drainage' });
  await group('AY-GNE23456', [1, 0], { status: 'removed' });
  await group('AY-NPHT2345', null);
  // The dashboard's gap rounds down to 30 days until 31 have passed.
  await group('AY-EDGE2345', [1, 0], { createdAt: new Date(NOW.getTime() - 31 * DAY) });
  await group('AY-DD234567', [1, 0], { createdAt: new Date(NOW.getTime() - 31 * DAY - 1) });
  // Fixed ones count: it may have come back. So do newer ones.
  await group('AY-FXED2345', [1, 0], { status: 'resolved' });
  await group('AY-LATER234', [1, 0], { createdAt: new Date(NOW.getTime() + DAY) });

  await upload();
  expect(await deliver()).toBe('done');
  expect(Object.keys(await scores()).sort()).toEqual(['AY-EDGE2345', 'AY-FXED2345', 'AY-LATER234']);
  expect((await row()).analysisStatus).toBe('done');
});

test('scores a merged report that is near when its lead isn’t', async () => {
  const { group, upload, deliver, scores } = await setup();
  const old = { createdAt: new Date(NOW.getTime() - 40 * DAY) };
  await group('AY-FAR23456', [1, 0], FAR);
  await group('AY-CHILD234', [1, 0], { ...NEAR, mergedInto: 'AY-FAR23456' });
  await group('AY-DD234567', [1, 0], old);
  await group('AY-CHILD345', [0, 1], { mergedInto: 'AY-DD234567' });
  await upload();
  await deliver();
  expect(await scores()).toEqual({ 'AY-CHILD234': 1, 'AY-CHILD345': 0 });
});

test('a photo deleted or replaced during the check isn’t scored', async () => {
  const { db, group, upload, deliver, scores, row } = await setup();
  await group('AY-SAME2345', [1, 0]);
  await group('AY-GNE23456', [1, 0]);
  await group('AY-NEWPHT23', [1, 0]);
  await upload();
  const transaction = db.transaction.bind(db);
  // The first saves the photo's vector, the second the scores.
  vi.spyOn(db, 'transaction')
    .mockImplementationOnce(transaction)
    .mockImplementationOnce(async (run) => {
      await db.delete(embeddings).where(eq(embeddings.reportId, 'AY-GNE23456'));
      await db
        .update(embeddings)
        .set({ createdAt: new Date(Date.now() + 1000) })
        .where(eq(embeddings.reportId, 'AY-NEWPHT23'));
      return transaction(run);
    });
  expect(await deliver()).toBe('done');
  expect(await scores()).toEqual({ 'AY-SAME2345': 1 });
  expect((await row()).analysisStatus).toBe('done');
});

test('two checks at once save one score for the pair', async () => {
  const { db, group, upload, deliver, scores } = await setup();
  await group('AY-SAME2345', [1, 0]);
  await upload();
  await db.insert(imageScores).values([
    { reportId: ID, otherId: 'AY-SAME2345', score: 1 },
    { reportId: 'AY-SAME2345', otherId: ID, score: 1 },
  ]);
  expect(await deliver()).toBe('done');
  expect(await scores()).toEqual({ 'AY-SAME2345': 1 });
});

test('no report is left with its score for a deleted photo', async () => {
  const { group, upload, deliver, scores, db, call, cookie } = await setup();
  await group('AY-LATER234', [1, 0], { createdAt: new Date(NOW.getTime() + DAY) });
  const { id } = (await (await upload()).json()) as { id: string };
  await deliver();
  expect(await scores()).toEqual({ 'AY-LATER234': 1 });

  await call('DELETE', `/api/reports/${ID}/photos/${id}`, { cookie });
  expect(await db.select().from(imageScores)).toEqual([]);
  // The next photo shows something else.
  await upload();
  await deliver(fakeAi(() => [0, 1]));
  expect(await scores()).toEqual({ 'AY-LATER234': 0 });
});

test('uses the radius and window an admin set', async () => {
  const { db, group, upload, deliver, scores } = await setup();
  const duplicates = { ...DEFAULT_PRIORITY_SETTINGS.duplicates, radiusMeters: 50, windowDays: 1 };
  await db
    .insert(settings)
    .values({ key: 'priority', value: { ...DEFAULT_PRIORITY_SETTINGS, duplicates } });
  await group('AY-FAR23456', [1, 0], FAR);
  await group('AY-DD234567', [1, 0], { createdAt: new Date(NOW.getTime() - 3 * DAY) });
  await upload();
  await deliver();
  expect(await scores()).toEqual({ 'AY-FAR23456': 1 });
});

test('doesn’t compare a report with itself, or vectors from another model', async () => {
  const { db, group, upload, deliver, scores } = await setup();
  await group('AY-LEAD2345', [0, 1]);
  await group('AY-THER2345', [1, 0]);
  await db
    .update(embeddings)
    .set({ model: 'an older one' })
    .where(eq(embeddings.reportId, 'AY-THER2345'));
  await upload();
  // Staff merged it before the check ran.
  await db.update(reports).set({ mergedInto: 'AY-LEAD2345' }).where(eq(reports.id, ID));
  await deliver();
  expect(await scores()).toEqual({ 'AY-LEAD2345': 0 });
});

test('a job delivered twice changes nothing the second time', async () => {
  const { group, upload, deliver, scores, row } = await setup();
  await group('AY-SAME2345', [1, 0]);
  await upload();
  await deliver();
  const before = [await row(), await scores()];
  const see = vi.fn(() => [0, 1]);
  expect(await deliver(fakeAi(see))).toBe('done');
  expect(await deliver(failingAi, 4)).toBe('done');
  expect(see).not.toHaveBeenCalled();
  expect([await row(), await scores()]).toEqual(before);
});

test('two deliveries at once save one result', async () => {
  const { group, upload, deliver, scores, row } = await setup();
  await group('AY-SAME2345', [1, 0]);
  await upload();
  // The second runs from start to end while the first waits for the AI.
  const slow = fakeAi(async () => {
    expect(await deliver()).toBe('done');
    return [0, 1];
  });
  expect(await deliver(slow)).toBe('done');
  expect(await scores()).toEqual({ 'AY-SAME2345': 1 });
  expect((await row()).analysisStatus).toBe('done');
});

test('a result for a photo that was deleted meanwhile isn’t saved', async () => {
  const { call, cookie, db, group, upload, deliver, queue, scores, row } = await setup();
  await group('AY-SAME2345', [1, 0]);
  const { id } = (await (await upload()).json()) as { id: string };
  const old = queue.sent[0];
  const deletedMeanwhile = fakeAi(async () => {
    await call('DELETE', `/api/reports/${ID}/photos/${id}`, { cookie });
    // A new first photo, so that the report is pending again.
    await upload();
    return [1, 0];
  });
  expect(await deliver(deletedMeanwhile)).toBe('done');
  expect((await row()).analysisStatus).toBe('pending');
  expect(await db.select().from(embeddings)).toHaveLength(1);
  expect(await scores()).toEqual({});

  expect(queue.sent).toHaveLength(2);
  expect(queue.sent[1]).not.toEqual(old);
  expect(await deliver(fakeAi(() => [0, 1]))).toBe('done');
  expect(await scores()).toEqual({ 'AY-SAME2345': 0 });
});

test('a check staff already did by eye isn’t overwritten', async () => {
  const { db, upload, deliver, row } = await setup();
  await upload();
  await db.update(reports).set({ analysisStatus: 'checked' }).where(eq(reports.id, ID));
  await deliver();
  expect((await row()).analysisStatus).toBe('checked');
});

test('a photo the AI can’t read is tried again, then marked for staff', async () => {
  const { upload, deliver, row } = await setup();
  muteErrors();
  await upload();
  for (const attempt of [1, 2, 3]) {
    expect(await deliver(failingAi, attempt)).toBe('retry');
    expect((await row()).analysisStatus).toBe('pending');
  }
  expect(await deliver(failingAi, 4)).toBe('done');
  expect(await row()).toMatchObject({
    analysisStatus: 'failed',
    analysisError: 'Couldn’t analyse the photo',
  });
});

test('a failed check is tried again after 10, 20 and 40 seconds', async () => {
  const { db, upload, queue, bucket } = await setup();
  muteErrors();
  await upload();
  const delays: number[] = [];
  for (const attempts of [1, 2, 3]) {
    const message = {
      body: queue.sent[0],
      attempts,
      ack: () => {},
      retry: (options: { delaySeconds: number }) => void delays.push(options.delaySeconds),
    };
    await runJobs([message], { db, files: bucket.files, ai: failingAi });
  }
  expect(delays).toEqual([10, 20, 40]);
});

test('a check is tried again if giving up on it can’t be saved', async () => {
  const { db, upload, deliver, row } = await setup();
  muteErrors();
  await upload();
  const update = db.update;
  db.update = () => {
    throw new Error('The database is down');
  };
  expect(await deliver(failingAi, 4)).toBe('retry');
  db.update = update;
  expect(await deliver(failingAi, 5)).toBe('done');
  expect((await row()).analysisStatus).toBe('failed');
});

test('jobs in a batch run one at a time, and one that fails doesn’t stop the rest', async () => {
  const { db, bucket } = await setup();
  muteErrors();
  let running = 0;
  const log: string[] = [];
  const files = {
    ...bucket.files,
    async delete(key: string) {
      running += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      log.push(`${key}: ${running} running`);
      running -= 1;
      if (key === 'b.jpg') throw new Error('R2 is down');
    },
  };
  const outcomes: string[] = [];
  const messages = ['a.jpg', 'b.jpg', 'c.jpg'].map((key) => ({
    body: { type: 'delete-file' as const, reportId: ID, key },
    attempts: 1,
    ack: () => void outcomes.push('done'),
    retry: () => void outcomes.push('retry'),
  }));
  await runJobs(messages, { db, files, ai: failingAi });
  expect(log).toEqual(['a.jpg: 1 running', 'b.jpg: 1 running', 'c.jpg: 1 running']);
  expect(outcomes).toEqual(['done', 'retry', 'done']);
});

test('if comparing fails, the vector is kept and the AI isn’t asked again', async () => {
  const { db, upload, deliver, row } = await setup();
  muteErrors();
  await upload();
  const findSettings = db.query.settings.findFirst;
  db.query.settings.findFirst = (() => {
    throw new Error('The database is down');
  }) as unknown as typeof findSettings;
  const see = vi.fn(() => [1, 0]);
  expect(await deliver(fakeAi(see), 1)).toBe('retry');
  expect(await deliver(fakeAi(see), 4)).toBe('done');
  expect(see).toHaveBeenCalledTimes(1);
  expect(await row()).toMatchObject({
    analysisStatus: 'failed',
    analysisError: 'Couldn’t compare with nearby reports',
  });
  expect(await db.select().from(embeddings)).toHaveLength(1);
});

test('if the job can’t be queued, the photo is saved and staff are asked to look', async () => {
  const { db, queue, upload, row } = await setup();
  muteErrors();
  queue.failing = true;
  expect((await upload()).status).toBe(201);
  expect(await db.select().from(photos)).toHaveLength(1);
  expect(await row()).toMatchObject({
    analysisStatus: 'failed',
    analysisError: 'Couldn’t analyse the photo',
  });
});

test('an AI that doesn’t answer is given up on after 10 seconds', async () => {
  // Skips the wait: the signal is one that has already run out.
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
  const hanging: Ai = {
    run: (_model, _input, { signal }) =>
      new Promise((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason as Error);
      }),
  };
  await expect(embedPhoto(hanging, jpeg())).rejects.toThrow('aborted');
  expect(timeout).toHaveBeenCalledWith(10_000);
  timeout.mockRestore();
});

test('an answer that isn’t a usable vector is an error', async () => {
  const answers = [{}, { data: [] }, { data: [{ embedding: [1, 2] }] }];
  for (const answer of answers) {
    await expect(embedPhoto({ run: async () => answer }, jpeg())).rejects.toThrow(/768/);
  }
  await expect(
    embedPhoto(
      fakeAi(() => [0]),
      jpeg(),
    ),
  ).rejects.toThrow(/768/);
  await expect(
    embedPhoto(
      fakeAi(() => [Number.NaN]),
      jpeg(),
    ),
  ).rejects.toThrow(/768/);
});

test('vectors have length 1, and survive being stored', async () => {
  const vector = await embedPhoto(
    fakeAi(() => [3, 4]),
    jpeg(),
  );
  expect(Math.hypot(...vector)).toBeCloseTo(1);
  expect(similarity(vector, vector)).toBeCloseTo(1);
  // At an odd offset, as in a buffer shared with other data.
  const blob = toBlob(vector);
  const shifted = Buffer.concat([Buffer.alloc(1), blob]).subarray(1);
  expect(fromBlob(shifted)).toEqual(vector);
});

test('distance is in metres', () => {
  // 0.0002 degrees of latitude is about 22 m.
  const here = { latitude: 10.333, longitude: 123.896 };
  expect(distanceMeters(here, { ...here, latitude: 10.3332 })).toBeCloseTo(22.24, 1);
});

test('missing or invalid settings fall back to the defaults', () => {
  const defaults = { radiusMeters: 30, windowDays: 30 };
  expect(duplicateLimits({ duplicates: { radiusMeters: 50, windowDays: 'x' } })).toEqual({
    radiusMeters: 50,
    windowDays: 30,
  });
  for (const nothing of [undefined, null, {}, { duplicates: null }]) {
    expect(duplicateLimits(nothing)).toEqual(defaults);
  }
});
