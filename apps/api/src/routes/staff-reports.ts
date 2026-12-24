import { and, desc, eq, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { SQLiteUpdateSetSource } from 'drizzle-orm/sqlite-core';
import { Hono } from 'hono';
import { z } from 'zod';

import type { AppEnv } from '../app.ts';
import type { Database } from '../db/client.ts';
import { reports } from '../db/schema.ts';
import { ANALYSIS_TIMEOUT_MS, openStatuses } from '../domain.ts';
import { ApiError, jsonBody } from '../http.ts';
import { requireStaff } from '../permissions.ts';
import { listPhotos, photoUrl, withThumbnail } from '../photos.ts';

/*
 * The staff queue. Changes go to a whole issue group, the lead and every report merged into it, so
 * each resident sees them on their own report. `:id` is always the lead's.
 */

type Report = typeof reports.$inferSelect;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const inGroup = (id: string) => or(eq(reports.id, id), eq(reports.mergedInto, id));

/** A group's lead. Refuses a report that was merged into another. */
async function findLead(db: Database | Transaction, id: string) {
  const [lead] = await db.select().from(reports).where(eq(reports.id, id));
  if (!lead) throw new ApiError(404, 'NOT_FOUND', 'That report no longer exists.');
  const { mergedInto } = lead;
  if (mergedInto) {
    throw new ApiError(409, 'MERGED', `${id} was merged into ${mergedInto}.`, { mergedInto });
  }
  return lead;
}

/**
 * Updates a group in one statement, since each one is a round trip made while holding the
 * database's write lock. In `changes`, columns read as they were before the update. Returns every
 * report in the group, so the dashboard can show the result without loading everything again.
 */
function updateGroup(
  db: Database,
  id: string,
  changes: (lead: Report) => SQLiteUpdateSetSource<typeof reports>,
  only?: SQL,
) {
  return db.transaction(async (tx) => {
    const lead = await findLead(tx, id);
    await tx
      .update(reports)
      .set(changes(lead))
      .where(and(inGroup(id), only));
    return tx.select().from(reports).where(inGroup(id)).orderBy(reports.createdAt);
  });
}

const wasRemoved = sql`${reports.status} = 'removed'`;
const noteBeforeRemoval = sql`json_extract(${reports.preRemoval}, '$.statusNote')`;

const note = z.string().trim().max(2000, 'Use at most 2,000 characters.');

export const staffReportRoutes = new Hono<AppEnv>()
  .use(requireStaff)

  // shortcut: sends every report ever filed; once that gets slow, send open ones plus the last 90
  // days and load older ones only for the All reports page.
  .get('/', async (c) => {
    const all = await c.get('db').select().from(reports).orderBy(desc(reports.createdAt));
    return c.json({ reports: all.map((report) => withThumbnail(c, report)) });
  })

  /** The photos on a report and on every report merged into it. */
  .get('/:id/photos', async (c) => {
    const db = c.get('db');
    const { id } = await findLead(db, c.req.param('id'));
    const photos = await listPhotos(db, inGroup(id));
    return c.json({
      photos: photos.map(({ key, ...photo }) => ({ ...photo, url: photoUrl(c, key) })),
    });
  })

  .post(
    '/:id/status',
    jsonBody(z.strictObject({ status: z.enum([...openStatuses, 'resolved']) })),
    async (c) => {
      const { status } = c.req.valid('json');
      const now = new Date();
      const resolved = status === 'resolved';
      const group = await updateGroup(c.get('db'), c.req.param('id'), (lead) => ({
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
      }));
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
      const group = await updateGroup(c.get('db'), id, () => ({ severity }), eq(reports.id, id));
      return c.json({ reports: group.map((report) => withThumbnail(c, report)) });
    },
  )

  /** Posts an update to everyone who reported the issue. */
  .post(
    '/:id/note',
    jsonBody(z.strictObject({ note: note.min(1, 'Write an update before sending it.') })),
    async (c) => {
      const { note: statusNote } = c.req.valid('json');
      const group = await updateGroup(c.get('db'), c.req.param('id'), () => ({ statusNote }));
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
        c.get('db'),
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
      c.get('db'),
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
      c.get('db'),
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
      c.get('db'),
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
