import { and, eq, exists, gte, inArray, ne, or } from 'drizzle-orm';

import type { Database, Transaction } from './db/client.ts';
import { embeddings, imageScores, photos, reports } from './db/schema.ts';
import { distanceMeters } from './distance.ts';
import { embedPhoto, EMBEDDING_MODEL, fromBlob, similarity, toBlob, type Ai } from './embedding.ts';
import type { Files } from './photos.ts';
import { duplicateLimits } from './settings.ts';

/*
 * The photo check (FR-15): compares a new report's first photo with those of the reports in nearby
 * issue groups, and saves how alike they are. The dashboard combines that with distance and time to
 * suggest duplicates. Uploading the photo sets the report to 'pending' and queues this.
 *
 * The queue can deliver a job twice, or late. So nothing is saved unless the report is still
 * pending for the same photo: not once it's finished, staff checked the photo by eye, or the photo
 * was deleted. No transaction is open while waiting for R2 or the AI.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export type PhotoCheck = { reportId: string; photoId: string };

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
    // Leaves out photos that were deleted or replaced meanwhile.
    const others = scores.map(({ otherId }) => otherId);
    const current = await tx
      .select({ id: embeddings.reportId, createdAt: embeddings.createdAt })
      .from(embeddings)
      .where(inArray(embeddings.reportId, others));
    const madeAt = new Map(current.map(({ id, createdAt }) => [id, createdAt.getTime()]));
    const pairs = scores
      .filter(({ otherId, vectorMadeAt }) => madeAt.get(otherId) === vectorMadeAt)
      .flatMap(({ otherId, score }) => [
        { reportId: report.id, otherId, score },
        { reportId: otherId, otherId: report.id, score },
      ]);
    if (pairs.length === 0) return;
    // The other report's check may have been running too, and have saved the same scores.
    await tx.insert(imageScores).values(pairs).onConflictDoNothing();
  });
}

/** Scores every photo in the nearby groups, not just matches: a low score can rule a group out. */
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
  // Merged reports too: they can be close enough when their lead isn't, and be unmerged later.
  const candidates = await db
    .select({ id: reports.id, latitude: reports.latitude, longitude: reports.longitude })
    .from(reports)
    .where(
      and(
        eq(reports.category, report.category),
        gte(reports.createdAt, oldest),
        ne(reports.id, report.id),
        // Staff took it down as invalid, so it isn't an issue to match.
        ne(reports.status, 'removed'),
      ),
    );
  const nearby = candidates
    .filter((other) => distanceMeters(report, other) <= radiusMeters)
    .map((other) => other.id);
  if (nearby.length === 0) return [];

  const vectors = await db
    .select({
      id: embeddings.reportId,
      vector: embeddings.vector,
      createdAt: embeddings.createdAt,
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
  return vectors.map(({ id, vector: other, createdAt }) => ({
    otherId: id,
    score: Number(similarity(vector, fromBlob(other)).toFixed(4)),
    vectorMadeAt: createdAt.getTime(),
  }));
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
