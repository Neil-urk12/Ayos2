// Priority weights and duplicate limits: who may read and change them, what's refused, and the
// defaults. Includes the settings cases from firebase/tests/rules.test.mjs and test_logic.py.
import { eq } from 'drizzle-orm';
import { expect, onTestFinished, test, vi } from 'vitest';

import { settings, user } from '../src/db/schema.ts';
import type { UserRole } from '../src/domain.ts';
import { DEFAULT_PRIORITY_SETTINGS, prioritySettings, usableSettings } from '../src/settings.ts';
import { testApi } from './harness.ts';

const DEFAULTS = DEFAULT_PRIORITY_SETTINGS;
const CHANGED = {
  weights: { severity: 0.4, safety: 0.3, age: 0.1, reports: 0.2 },
  criticalThreshold: 70,
  duplicates: {
    radiusMeters: 50,
    windowDays: 14,
    threshold: 0.8,
    distanceWeight: 0.7,
    timeWeight: 0.3,
    imageWeight: 0.5,
  },
};

async function setup() {
  const api = await testApi();
  const admin = await api.signUp('admin@example.com', 'admin');
  const load = async (cookie?: string) => {
    const response = await api.call('GET', '/api/settings', { cookie });
    expect(response.status).toBe(200);
    return (await response.json()) as typeof DEFAULTS & { updatedAt: string | null };
  };
  const save = async (body: unknown, cookie: string | undefined = admin) => {
    const response = await api.call('PUT', '/api/settings', { cookie, body });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  return { ...api, admin, load, save };
}

test('everyone can read the settings, and only admins can change them', async () => {
  const { load, save, signUp, call, db } = await setup();
  const body = { ...CHANGED, updatedAt: null };
  const guest = await call('PUT', '/api/settings', { body });
  expect(guest.status).toBe(401);
  expect(await load()).toEqual({ ...DEFAULTS, updatedAt: null });
  for (const role of ['resident', 'staff'] satisfies UserRole[]) {
    const cookie = await signUp(`${role}@example.com`, role);
    expect((await save(body, cookie)).status).toBe(403);
    expect(await load(cookie)).toEqual({ ...DEFAULTS, updatedAt: null });
  }
  expect(await db.select().from(settings)).toEqual([]);
  expect((await save(body)).status).toBe(200);
});

test('a change is saved with who made it and when, which only the database shows', async () => {
  const { load, save, signUp, db } = await setup();
  const colleague = await signUp('colleague@example.com', 'admin');
  const before = Date.now();
  const first = await save({ ...DEFAULTS, updatedAt: null });
  const { status, body } = await save({ ...CHANGED, updatedAt: first.body.updatedAt }, colleague);
  expect(status).toBe(200);
  expect(body).toEqual({ ...CHANGED, updatedAt: expect.any(String) });
  expect(await load()).toEqual(body);

  const [{ id }] = await db.select().from(user).where(eq(user.email, 'colleague@example.com'));
  const rows = await db.select().from(settings);
  expect(rows).toEqual([
    { key: 'priority', value: CHANGED, updatedBy: id, updatedAt: new Date(body.updatedAt) },
  ]);
  expect(rows[0].updatedAt.getTime()).toBeGreaterThanOrEqual(before);
});

test('an admin can’t undo a change made since they loaded the settings', async () => {
  const { load, save } = await setup();
  // Every save is in the same millisecond.
  vi.useFakeTimers({ toFake: ['Date'] });
  onTestFinished(() => void vi.useRealTimers());
  const other = { ...DEFAULTS, criticalThreshold: 90 };
  // Neither had saved settings to load.
  const first = await save({ ...CHANGED, updatedAt: null });
  expect(first.status).toBe(200);
  expect(await save({ ...other, updatedAt: null })).toMatchObject({
    status: 409,
    body: { code: 'CHANGED' },
  });

  // Both loaded the same ones.
  const { updatedAt } = await load();
  expect((await save({ ...other, updatedAt })).status).toBe(200);
  expect((await save({ ...CHANGED, updatedAt })).status).toBe(409);
  expect(await load()).toMatchObject(other);

  // After loading the new ones, it goes through.
  expect((await save({ ...CHANGED, updatedAt: (await load()).updatedAt })).status).toBe(200);
  expect(await load()).toMatchObject(CHANGED);
});

test('of several saves at once, one goes through', async () => {
  const { load, save } = await setup();
  const { updatedAt } = (await save({ ...DEFAULTS, updatedAt: null })).body;
  const cutoffs = [60, 61, 62, 63, 64];
  const results = await Promise.all(
    cutoffs.map((criticalThreshold) => save({ ...CHANGED, criticalThreshold, updatedAt })),
  );
  expect(results.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409, 409]);
  const winner = results.findIndex(({ status }) => status === 200);
  expect((await load()).criticalThreshold).toBe(cutoffs[winner]);
});

type Change = Record<string, unknown>;
const weights = (change: Change) => ({ weights: { ...CHANGED.weights, ...change } });
const duplicates = (change: Change) => ({ duplicates: { ...CHANGED.duplicates, ...change } });

test.each<[string, Change, string]>([
  ['a weight below 0', weights({ severity: -0.1, safety: 0.8 }), 'weights.severity'],
  ['a weight above 1', weights({ severity: 1.1 }), 'weights.severity'],
  ['a weight as text', weights({ age: '0.1' }), 'weights.age'],
  ['a missing weight', weights({ reports: undefined }), 'weights.reports'],
  ['an unknown weight', weights({ noise: 0 }), 'weights'],
  ['priority weights below 1', weights({ severity: 0.39 }), 'weights'],
  ['priority weights above 1', weights({ severity: 0.41 }), 'weights'],
  ['no weights', { weights: undefined }, 'weights'],
  ['a low cutoff', { criticalThreshold: 49.9 }, 'criticalThreshold'],
  ['a high cutoff', { criticalThreshold: 101 }, 'criticalThreshold'],
  ['an empty cutoff', { criticalThreshold: null }, 'criticalThreshold'],
  ['a radius of 0', duplicates({ radiusMeters: 0 }), 'duplicates.radiusMeters'],
  ['a small radius', duplicates({ radiusMeters: 9 }), 'duplicates.radiusMeters'],
  ['a large radius', duplicates({ radiusMeters: 201 }), 'duplicates.radiusMeters'],
  ['a short window', duplicates({ windowDays: 6 }), 'duplicates.windowDays'],
  ['a long window', duplicates({ windowDays: 91 }), 'duplicates.windowDays'],
  ['a low match score', duplicates({ threshold: 0.49 }), 'duplicates.threshold'],
  ['a match score of 1', duplicates({ threshold: 1 }), 'duplicates.threshold'],
  ['a photo weight above 1', duplicates({ imageWeight: 1.1 }), 'duplicates.imageWeight'],
  ['a missing photo weight', duplicates({ imageWeight: undefined }), 'duplicates.imageWeight'],
  ['closeness weights above 1', duplicates({ distanceWeight: 0.701 }), 'duplicates'],
  ['closeness weights below 1', duplicates({ timeWeight: 0.299 }), 'duplicates'],
  ['no time loaded', { updatedAt: undefined }, 'updatedAt'],
  ['a time that isn’t one', { updatedAt: 'yesterday' }, 'updatedAt'],
  ['an unknown field', { theme: 'dark' }, ''],
])('refuses %s', async (_, change, field) => {
  const { save, db } = await setup();
  const { status, body } = await save({ ...CHANGED, updatedAt: null, ...change });
  expect(status).toBe(400);
  expect(body).toEqual({ code: 'INVALID', message: expect.any(String), field });
  expect(await db.select().from(settings)).toEqual([]);
});

test('accepts the limits, and weights that only add up after rounding', () => {
  const accepts = (change: Change) => prioritySettings.safeParse({ ...CHANGED, ...change }).success;
  for (const change of [
    weights({ severity: 0, safety: 0, age: 0, reports: 1 }),
    weights({ severity: 0.333, safety: 0.333, age: 0.333, reports: 0 }),
    { criticalThreshold: 50 },
    { criticalThreshold: 100 },
    duplicates({ radiusMeters: 10, windowDays: 7, threshold: 0.5, imageWeight: 0 }),
    duplicates({ radiusMeters: 200, windowDays: 90, threshold: 0.99, imageWeight: 1 }),
    duplicates({ distanceWeight: 1, timeWeight: 0 }),
    // 1.0000000000000002 in floating point.
    duplicates({ distanceWeight: 0.36, timeWeight: 0.64 + 2 ** -52 }),
  ]) {
    expect(accepts(change), JSON.stringify(change)).toBe(true);
  }
  expect(prioritySettings.parse(DEFAULTS)).toEqual(DEFAULTS);
});

test.each<[string, unknown, object]>([
  ['nothing', undefined, DEFAULTS],
  ['null', null, DEFAULTS],
  ['text', 'x', DEFAULTS],
  ['an empty object', {}, DEFAULTS],
  ['empty groups', { weights: null, duplicates: [] }, DEFAULTS],
  [
    'one good and one bad number',
    { duplicates: { radiusMeters: 50, windowDays: 'x' } },
    { ...DEFAULTS, duplicates: { ...DEFAULTS.duplicates, radiusMeters: 50 } },
  ],
  [
    'a radius of 0',
    { ...CHANGED, ...duplicates({ radiusMeters: 0 }) },
    { ...CHANGED, ...duplicates({ radiusMeters: 30 }) },
  ],
  [
    'a missing cutoff',
    { ...CHANGED, criticalThreshold: null },
    { ...CHANGED, criticalThreshold: 80 },
  ],
  [
    'priority weights that don’t add up',
    { ...CHANGED, ...weights({ age: 0.5 }) },
    { ...CHANGED, weights: DEFAULTS.weights },
  ],
  [
    'closeness weights that don’t add up',
    { ...CHANGED, ...duplicates({ timeWeight: undefined }) },
    { ...CHANGED, ...duplicates({ distanceWeight: 0.6, timeWeight: 0.4 }) },
  ],
])('falls back to the defaults for %s', (_, saved, expected) => {
  const usable = usableSettings(saved);
  expect(usable).toEqual(expected);
  // So the dashboard can save what it loaded.
  expect(prioritySettings.safeParse(usable).success).toBe(true);
});

test('settings that aren’t usable are never sent', async () => {
  const { db, load } = await setup();
  await db.insert(settings).values({ key: 'priority', value: { duplicates: null } as never });
  expect(await load()).toEqual({ ...DEFAULTS, updatedAt: expect.any(String) });
});
