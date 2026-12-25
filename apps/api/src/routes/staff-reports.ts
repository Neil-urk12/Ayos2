import {
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  lt,
  max,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias, type SQLiteUpdateSetSource } from 'drizzle-orm/sqlite-core';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import type { AppEnv } from '../app.ts';
import type { Database } from '../db/client.ts';
import { imageScores, notDuplicateOf, reports, user } from '../db/schema.ts';
import { ANALYSIS_TIMEOUT_MS, openStatuses } from '../domain.ts';
import { inGroup, requireLead } from '../groups.ts';
import { ApiError, jsonBody } from '../http.ts';
import { announce } from '../notifications.ts';
import { requireStaff } from '../permissions.ts';
import { listPhotos, photoUrl, withThumbnail } from '../photos.ts';

/*
 * The staff queue. Changes go to a whole issue group, the lead and every report merged into it, so
 * each resident sees them on their own report. `:id` is always the lead's.
 */

type Report = typeof reports.$inferSelect;

/**
 * Updates a group in one statement, since each one is a round trip made while holding the
 * database's write lock. In `changes`, columns read as they were before the update. Tells the people
 * who reported it, and returns every report in the group, so the dashboard can show the result
 * without loading everything again. `changes` can refuse the change by throwing.
 */
async function updateGroup(
  c: Context<AppEnv>,
  id: string,
  changes: (lead: Report) => SQLiteUpdateSetSource<typeof reports>,
  only?: SQL,
) {
  const [before, after] = await c.get('db').transaction(async (tx) => {
    const group = () => tx.select().from(reports).where(inGroup(id)).orderBy(reports.createdAt);
    const before = await group();
    const lead = requireLead(
      before.find((report) => report.id === id),
      id,
    );
    await tx
      .update(reports)
      .set(changes(lead))
      .where(and(inGroup(id), only));
    return [before, await group()];
  });
  await announce(
    c,
    after.map((report) => ({ before: before.find(({ id }) => id === report.id)!, after: report })),
  );
  return after;
}

/** The reports duplicate review suggests matches for. Only they need what the next two load. */
const inReview = and(
  inArray(reports.status, openStatuses),
  isNull(reports.mergedInto),
  isNull(reports.recurrenceOf),
);

const other = alias(reports, 'other');
/** The group `other` is in now. */
const groupId = sql<string>`coalesce(${other.mergedInto}, ${other.id})`;

/** How alike each report's photo is to the most similar one in every group it was compared with. */
async function loadImageScores(db: Database) {
  const rows = await db
    .select({ id: reports.id, groupId, score: max(imageScores.score) })
    .from(reports)
    .innerJoin(imageScores, eq(imageScores.reportId, reports.id))
    .innerJoin(other, eq(other.id, imageScores.otherId))
    .where(and(inReview, ne(groupId, reports.id)))
    .groupBy(reports.id, groupId);
  const scores = new Map<string, Record<string, number>>();
  for (const { id, groupId, score } of rows) {
    scores.set(id, { ...scores.get(id), [groupId]: score! });
  }
  return scores;
}

/**
 * The groups staff said each report isn't a duplicate of. If such a group was merged into another,
 * that's the one: staff said they're the same problem.
 */
async function loadRejected(db: Database) {
  const rows = await db
    .selectDistinct({ id: reports.id, groupId })
    .from(reports)
    .innerJoin(notDuplicateOf, eq(notDuplicateOf.reportId, reports.id))
    .innerJoin(other, eq(other.id, notDuplicateOf.groupId))
    .where(and(inReview, ne(groupId, reports.id)));
  const rejected = new Map<string, string[]>();
  for (const { id, groupId } of rows) rejected.set(id, [...(rejected.get(id) ?? []), groupId]);
  return rejected;
}

const wasRemoved = sql`${reports.status} = 'removed'`;
const noteBeforeRemoval = sql`json_extract(${reports.preRemoval}, '$.statusNote')`;

/**
 * Whether the page showed the report as removed. A caller that leaves it out can't change a removed
 * one by accident.
 */
const removed = z.boolean().default(false);

/**
 * Refuses a change from a page that doesn't show yet that a colleague removed or restored the report:
 * a status would undo the removal, and an update would take the place of the reason for it.
 */
function requireSeen({ id, status }: Report, removed: boolean) {
  if (status === 'removed' && !removed) {
    throw new ApiError(
      409,
      'REMOVED',
      `${id} has been removed. Restore it first if it’s still a problem.`,
    );
  }
  if (status !== 'removed' && removed) {
    throw new ApiError(
      409,
      'NOT_REMOVED',
      `${id} isn’t removed any more. Check it before you try again.`,
    );
  }
}

const note = z.string().trim().max(2000, 'Use at most 2,000 characters.');

export const staffReportRoutes = new Hono<AppEnv>()
  .use(requireStaff)

  // shortcut: sends every report ever filed; once that gets slow, send open ones plus the last 90
  // days and load older ones only for the All reports page.
  .get('/', async (c) => {
    const db = c.get('db');
    const [all, scores, rejected] = await Promise.all([
      db
        .select({ ...getTableColumns(reports), mergedByName: user.name })
        .from(reports)
        .leftJoin(user, eq(user.id, reports.mergedBy))
        .orderBy(desc(reports.createdAt)),
      loadImageScores(db),
      loadRejected(db),
    ]);
    return c.json({
      reports: all.map((report) => ({
        ...withThumbnail(c, report),
        imageScores: scores.get(report.id) ?? {},
        notDuplicateOf: rejected.get(report.id) ?? [],
      })),
    });
  })

  /** The photos on a report and on every report merged into it. */
  .get('/:id/photos', async (c) => {
    const db = c.get('db');
    const id = c.req.param('id');
    const [report] = await db.select().from(reports).where(eq(reports.id, id));
    requireLead(report, id);
    const photos = await listPhotos(db, inGroup(id));
    return c.json({
      photos: photos.map(({ key, ...photo }) => ({ ...photo, url: photoUrl(c, key) })),
    });
  })

  .post(
    '/:id/status',
    jsonBody(z.strictObject({ status: z.enum([...openStatuses, 'resolved']), removed })),
    async (c) => {
      const { status, removed } = c.req.valid('json');
      const now = new Date();
      const resolved = status === 'resolved';
      const group = await updateGroup(c, c.req.param('id'), (lead) => {
        requireSeen(lead, removed);
        return {
          status,
          // Leaving 'removed' puts back the note from before, or residents would get the reason for
          // the removal as the latest update.
          statusNote: sql`case when ${wasRemoved} then ${noteBeforeRemoval} else ${reports.statusNote} end`,
          preRemoval: null,
          removedBy: null,
          // Reports merged into an already verified group weren't verified now.
          ...(status !== 'received' &&
            !lead.verifiedAt && {
              verifiedAt: sql`coalesce(${reports.verifiedAt}, ${now.getTime()})`,
            }),
          // The app asks the people who reported it "LGU marked this fixed. Is it?"
          awaitingConfirmation: resolved,
          resolvedAt: resolved ? now : null,
          // Resolving answers the residents' "Looks fixed", so those count as reviewed. Only the lead's:
          // staff aren't shown the ones a merged report got before the merge.
          ...(resolved && {
            fixReviewedCount: sql`case when ${reports.id} = ${lead.id} then ${reports.confirmFixed} else ${reports.fixReviewedCount} end`,
          }),
        };
      });
      return c.json({ reports: group.map((report) => withThumbnail(c, report)) });
    },
  )

  /** Severity belongs to the lead: it's part of the group's priority score. */
  .post(
    '/:id/severity',
    jsonBody(z.strictObject({ severity: z.int().min(1).max(5) })),
    async (c) => {
      const id = c.req.param('id');
      const { severity } = c.req.valid('json');
      const group = await updateGroup(c, id, () => ({ severity }), eq(reports.id, id));
      return c.json({ reports: group.map((report) => withThumbnail(c, report)) });
    },
  )

  /** Posts an update to everyone who reported the issue, or changes why it was removed. */
  .post(
    '/:id/note',
    jsonBody(z.strictObject({ note: note.min(1, 'Write an update before sending it.'), removed })),
    async (c) => {
      const { note: statusNote, removed } = c.req.valid('json');
      const group = await updateGroup(c, c.req.param('id'), (lead) => {
        requireSeen(lead, removed);
        return { statusNote };
      });
      return c.json({ reports: group.map((report) => withThumbnail(c, report)) });
    },
  )

  /** Takes an invalid issue down (FR-20). The reason is shown to the people who reported it. */
  .post(
    '/:id/remove',
    jsonBody(z.strictObject({ reason: note.min(1, 'Give a reason; reporters will see it.') })),
    async (c) => {
      const { reason } = c.req.valid('json');
      const removedBy = c.get('user')!.id;
      const group = await updateGroup(
        c,
        c.req.param('id'),
        () => ({
          status: 'removed',
          statusNote: reason,
          preRemoval: sql`json_object('status', ${reports.status}, 'statusNote', ${reports.statusNote})`,
          removedBy,
        }),
        // Removing again mustn't save 'removed' as the status to go back to.
        ne(reports.status, 'removed'),
      );
      return c.json({ reports: group.map((report) => withThumbnail(c, report)) });
    },
  )

  /** Undoes a removal: each report gets back its own status and note. */
  .post('/:id/restore', async (c) => {
    const group = await updateGroup(
      c,
      c.req.param('id'),
      () => ({
        status: sql`coalesce(json_extract(${reports.preRemoval}, '$.status'), 'received')`,
        statusNote: noteBeforeRemoval,
        preRemoval: null,
        removedBy: null,
      }),
      eq(reports.status, 'removed'),
    );
    return c.json({ reports: group.map((report) => withThumbnail(c, report)) });
  })

  /**
   * Keeps an issue open after "Looks fixed" answers: staff checked and it's still broken. `seen` is
   * how many answers they were shown, so ones that arrive meanwhile still flag it. It never goes
   * down, or an out-of-date page would flag answers a colleague already reviewed.
   */
  .post('/:id/keep-open', jsonBody(z.strictObject({ seen: z.int().min(0) })), async (c) => {
    const id = c.req.param('id');
    const { seen } = c.req.valid('json');
    const group = await updateGroup(
      c,
      id,
      (lead) => ({
        fixReviewedCount: Math.max(lead.fixReviewedCount, Math.min(seen, lead.confirmFixed)),
      }),
      eq(reports.id, id),
    );
    return c.json({ reports: group.map((report) => withThumbnail(c, report)) });
  })

  /**
   * Clears "Needs manual check": staff looked at the photos whose check failed or timed out. Others
   * in the group are left alone, so one that's still running can finish.
   */
  .post('/:id/photos-checked', async (c) => {
    const now = new Date();
    const group = await updateGroup(
      c,
      c.req.param('id'),
      () => ({
        analysisStatus: 'checked',
        analysisCheckedBy: c.get('user')!.id,
        analysisUpdatedAt: now,
      }),
      or(
        eq(reports.analysisStatus, 'failed'),
        and(
          eq(reports.analysisStatus, 'pending'),
          lt(reports.analysisUpdatedAt, new Date(now.getTime() - ANALYSIS_TIMEOUT_MS)),
        ),
      ),
    );
    return c.json({ reports: group.map((report) => withThumbnail(c, report)) });
  });
