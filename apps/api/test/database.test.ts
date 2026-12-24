import { eq } from 'drizzle-orm';
import { expect, test } from 'vitest';

import type { Database } from '../src/db/client.ts';
import {
  confirmations,
  duplicateSuggestions,
  photos,
  reports,
  settings,
  supporters,
  tips,
  user,
} from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import { DEFAULT_PRIORITY_SETTINGS } from '../src/settings.ts';
import { testDatabase } from './harness.ts';

const report = (id: string, extra: Partial<typeof reports.$inferInsert> = {}) => ({
  id,
  reporterId: 'ana',
  title: 'Road damage on Gorordo Ave',
  category: 'road' as const,
  description: 'Deep pothole',
  danger: false,
  street: 'Gorordo Ave',
  area: 'Lahug',
  latitude: 10.333,
  longitude: 123.896,
  accuracy: 8,
  ...extra,
});

async function withAna(): Promise<Database> {
  const db = await testDatabase();
  await db.insert(user).values({ id: 'ana', name: 'Ana', email: 'ana@example.com', lgu: 'Cebu' });
  return db;
}

test('a new report starts as received, with one supporter counted', async () => {
  const db = await withAna();
  const [row] = await db.insert(reports).values(report('AY-1')).returning();
  expect(row).toMatchObject({
    status: 'received',
    reportCount: 1,
    awaitingConfirmation: false,
    mergedInto: null,
    severity: null,
    createdAt: expect.any(Date),
  });
});

test.each([
  ['an unknown category', { category: 'noise' as never }],
  ['an unknown status', { status: 'lost' as never }],
  ['an unknown photo check status', { analysisStatus: 'maybe' as never }],
  ['severity out of range', { severity: 6 }],
  ['a latitude off the globe', { latitude: 91 }],
  ['a longitude off the globe', { longitude: -181 }],
  ['a count below one', { reportCount: 0 }],
  ['a merge into itself', { mergedInto: 'AY-1' }],
])('the database refuses %s', async (_, wrong) => {
  const db = await withAna();
  await expect(db.insert(reports).values(report('AY-1', wrong))).rejects.toThrow();
});

test('decisions on duplicates outlive the reports they are about', async () => {
  const db = await withAna();
  await db.insert(reports).values([report('AY-1'), report('AY-2')]);
  await db.insert(duplicateSuggestions).values({
    reportId: 'AY-2',
    groupId: 'AY-1',
    decision: 'rejected',
    reviewedBy: 'ana',
  });
  await db.delete(reports);
  expect(await db.select().from(duplicateSuggestions)).toHaveLength(1);
});

test('each person counts once per report, and gets three photos at most', async () => {
  const db = await withAna();
  await db.insert(reports).values(report('AY-1'));
  const mine = { reportId: 'AY-1', userId: 'ana' };

  await db.insert(supporters).values(mine);
  await expect(db.insert(supporters).values(mine)).rejects.toThrow();

  await db.insert(confirmations).values({ ...mine, value: 'fixed' });
  await expect(
    db.insert(confirmations).values({ ...mine, value: 'still_there' }),
  ).rejects.toThrow();

  const photo = (position: number, id = `p${position}`) => ({ ...mine, id, key: id, position });
  await db.insert(photos).values([photo(0), photo(1), photo(2)]);
  await expect(db.insert(photos).values(photo(2, 'again'))).rejects.toThrow();
  await expect(db.insert(photos).values(photo(3))).rejects.toThrow();
});

test('a failed transaction leaves nothing behind', async () => {
  const db = await withAna();
  const failed = db.transaction(async (tx) => {
    await tx.insert(reports).values(report('AY-1'));
    throw new Error('stop');
  });
  await expect(failed).rejects.toThrow('stop');
  expect(await db.select().from(reports)).toEqual([]);
});

test('seeding fills an empty database, and leaves edited data alone', async () => {
  const db = await testDatabase();
  const first = await seed(db);
  expect(first.tipsAdded).toBeGreaterThan(0);
  expect(first.settingsAdded).toBe(true);
  expect((await db.query.settings.findFirst())?.value).toEqual(DEFAULT_PRIORITY_SETTINGS);

  const edited = { ...DEFAULT_PRIORITY_SETTINGS, criticalThreshold: 90 };
  await db.update(settings).set({ value: edited });
  const [removed] = await db.select().from(tips).limit(1);
  await db.delete(tips).where(eq(tips.id, removed.id));

  expect(await seed(db)).toEqual({ tipsAdded: 0, settingsAdded: false });
  expect((await db.query.settings.findFirst())?.value).toEqual(edited);
  expect(await db.select().from(tips)).toHaveLength(first.tipsAdded - 1);
});
