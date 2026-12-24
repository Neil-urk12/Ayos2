import { and, eq, exists, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import type { Database } from './db/client.ts';
import { embeddings, imageScores, photos, reports } from './db/schema.ts';
import { distanceMeters } from './distance.ts';
import { embedPhoto, EMBEDDING_MODEL, fromBlob, similarity, toBlob, type Ai } from './embedding.ts';
import type { Files } from './photos.ts';
import { duplicateLimits } from './settings.ts';

/*
 * The photo check (FR-15): compares a new report's first photo with those of nearby issue groups,
 * and saves how alike they are. The dashboard combines that with distance and time to suggest
 * duplicates. Uploading the photo sets the report to 'pending' and queues this.
 *
 * The queue can deliver a job twice, or late. So nothing is saved unless the report is still
 * pending for the same photo: not once it's finished, staff checked the photo by eye, or the photo
 * was deleted. No transaction is open while waiting for R2 or the AI.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export type PhotoCheck = { reportId: string; photoId: string };

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const stillWaiting = (db: Database | Transaction, { reportId, photoId }: PhotoCheck) =>
  and(
    eq(reports.id, reportId),
    eq(reports.analysisStatus, 'pending'),
    exists(
      db
        .select({ id: photos.id })
        .from(photos)
        .where(and(eq(photos.id, photoId), eq(photos.reportId, reports.id))),
    ),
  );

export async function checkPhoto(
  { db, files, ai }: { db: Database; files: Files; ai: Ai },
  check: PhotoCheck,
) {
  const [report] = await db
    .select({
      id: reports.id,
      category: reports.category,
      latitude: reports.latitude,
      longitude: reports.longitude,
      createdAt: reports.createdAt,
      key: photos.key,
      // From an earlier try that got this far; the AI doesn't need to see the photo again.
      vector: embeddings.vector,
    })
    .from(reports)
    .innerJoin(photos, eq(photos.id, check.photoId))
    .leftJoin(
      embeddings,
      and(eq(embeddings.reportId, reports.id), eq(embeddings.model, EMBEDDING_MODEL)),
    )
    .where(stillWaiting(db, check));
  if (!report) return;

  let vector: Float32Array | null = report.vector && fromBlob(report.vector);
  if (!vector) {
    const file = await files.get(report.key);
    if (!file) throw new Error(`The photo of ${report.id} is missing from R2.`);
    vector = await embedPhoto(ai, new Uint8Array(await file.arrayBuffer()));
    const row = { vector: toBlob(vector), model: EMBEDDING_MODEL, createdAt: new Date() };
    const saved = await db.transaction(async (tx) => {
      const waiting = await tx
        .select({ id: reports.id })
        .from(reports)
        .where(stillWaiting(tx, check));
      if (waiting.length === 0) return false;
      await tx
        .insert(embeddings)
        .values({ reportId: report.id, ...row })
        .onConflictDoUpdate({ target: embeddings.reportId, set: row });
      return true;
    });
    if (!saved) return;
  }

  const scores = await compare(db, report, vector);
  await db.transaction(async (tx) => {
    const done = await tx
      .update(reports)
      .set({ analysisStatus: 'done', analysisUpdatedAt: new Date() })
      .where(stillWaiting(tx, check))
      .returning({ id: reports.id });
    if (done.length === 0 || scores.length === 0) return;
    await tx
      .insert(imageScores)
      .values(scores)
      .onConflictDoUpdate({
        target: [imageScores.reportId, imageScores.groupId],
        // Another report's own check knows best how it compares with this one.
        set: {
          score: sql`case when ${imageScores.reportId} = ${report.id} then excluded.score else ${imageScores.score} end`,
        },
      });
  });
}

/**
 * Scores every nearby group, not just the matches, so that a low score can rule one out.
 *
 * The dashboard looks up a newer report's score for an older group. If the newer one was checked
 * first, say because this check had to be retried, it couldn't see this photo, so this saves its
 * score too.
 */
async function compare(
  db: Database,
  report: Pick<
    typeof reports.$inferSelect,
    'id' | 'category' | 'latitude' | 'longitude' | 'createdAt'
  >,
  vector: Float32Array,
) {
  const saved = await db.query.settings.findFirst({ where: (t) => eq(t.key, 'priority') });
  const { radiusMeters, windowDays } = duplicateLimits(saved?.value);
  // The dashboard applies the exact window. It rounds the gap down to days, hence the extra one.
  const oldest = new Date(report.createdAt.getTime() - (windowDays + 1) * DAY_MS);
  const groups = await db
    .select({ id: reports.id, latitude: reports.latitude, longitude: reports.longitude })
    .from(reports)
    .where(
      and(
        eq(reports.category, report.category),
        gte(reports.createdAt, oldest),
        ne(reports.id, report.id),
        isNull(reports.mergedInto),
        // Staff took it down as invalid, so it isn't an issue to match.
        ne(reports.status, 'removed'),
      ),
    );
  const nearby = groups
    .filter((group) => distanceMeters(report, group) <= radiusMeters)
    .map((group) => group.id);
  if (nearby.length === 0) return [];

  const vectors = await db
    .select({
      groupId: sql<string>`coalesce(${reports.mergedInto}, ${reports.id})`,
      id: reports.id,
      createdAt: reports.createdAt,
      vector: embeddings.vector,
    })
    .from(reports)
    .innerJoin(embeddings, eq(embeddings.reportId, reports.id))
    .where(
      and(
        or(inArray(reports.id, nearby), inArray(reports.mergedInto, nearby)),
        // Staff may already have merged this report into one of them.
        ne(reports.id, report.id),
        eq(embeddings.model, EMBEDDING_MODEL),
      ),
    );
  // A group's score is that of its most similar photo.
  const best = new Map<string, number>();
  const forNewer: (typeof imageScores.$inferInsert)[] = [];
  for (const { groupId, id, createdAt, vector: other } of vectors) {
    const score = Number(similarity(vector, fromBlob(other)).toFixed(4));
    if (id === groupId && createdAt >= report.createdAt) {
      forNewer.push({ reportId: id, groupId: report.id, score });
    }
    best.set(groupId, Math.max(score, best.get(groupId) ?? 0));
  }
  const own = [...best].map(([groupId, score]) => ({ reportId: report.id, groupId, score }));
  return [...own, ...forNewer];
}

/** Gives up on a check: the dashboard asks staff to look at the photo instead. */
export async function failCheck(db: Database, check: PhotoCheck) {
  const [embedded] = await db
    .select({ reportId: embeddings.reportId })
    .from(embeddings)
    .where(eq(embeddings.reportId, check.reportId));
  await db
    .update(reports)
    .set({
      analysisStatus: 'failed',
      analysisError: embedded
        ? 'Couldn’t compare with nearby reports'
        : 'Couldn’t analyse the photo',
      analysisUpdatedAt: new Date(),
    })
    .where(stillWaiting(db, check));
}
