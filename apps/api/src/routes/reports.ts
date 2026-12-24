import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { Hono } from 'hono';
import { z } from 'zod';

import type { AppEnv } from '../app.ts';
import type { Database, Transaction } from '../db/client.ts';
import { confirmations, reports, supporters } from '../db/schema.ts';
import {
  categories,
  categoryLabels,
  confirmationValues,
  openStatuses,
  REOPEN_NOTE,
} from '../domain.ts';
import { ApiError, jsonBody } from '../http.ts';
import { announce } from '../notifications.ts';
import { requireUser } from '../permissions.ts';
import { listPhotos, photoUrl, withThumbnail } from '../photos.ts';
import { requiredLine } from '../validation.ts';

/*
 * What residents and guests can do with reports. Replaces the resident half of
 * firebase/firestore.rules. Every change checks and writes in one transaction, and a transaction
 * holds the database's only write lock, so two requests can't both pass the same check.
 */

const lead = alias(reports, 'lead');

/**
 * Reports as anyone may see them. Who filed one is left out, because reports are public and hold
 * GPS positions; `mine` says whether the caller filed or joined it.
 */
const selectReports = (db: Database | Transaction, userId: string | undefined) =>
  db
    .select({
      id: reports.id,
      title: reports.title,
      category: reports.category,
      description: reports.description,
      danger: reports.danger,
      street: reports.street,
      area: reports.area,
      latitude: reports.latitude,
      longitude: reports.longitude,
      thumbnailKey: reports.thumbnailKey,
      status: reports.status,
      statusNote: reports.statusNote,
      assignedTo: reports.assignedTo,
      // A merged report shows when its group was verified. That isn't copied to the report's own
      // date, which staff see and the time-to-verify figure uses.
      verifiedAt: sql`coalesce(${lead.verifiedAt}, ${reports.verifiedAt})`.mapWith(
        reports.verifiedAt,
      ),
      resolvedAt: reports.resolvedAt,
      awaitingConfirmation: reports.awaitingConfirmation,
      reportCount: reports.reportCount,
      confirmStillThere: reports.confirmStillThere,
      confirmFixed: reports.confirmFixed,
      mergedInto: reports.mergedInto,
      createdAt: reports.createdAt,
      mine: sql`${supporters.userId} is not null`.mapWith(Boolean),
    })
    .from(reports)
    .leftJoin(lead, eq(lead.id, reports.mergedInto))
    .leftJoin(
      supporters,
      and(eq(supporters.reportId, reports.id), eq(supporters.userId, userId ?? '')),
    );

async function findReport(db: Database | Transaction, id: string, userId: string | undefined) {
  const [report] = await selectReports(db, userId).where(eq(reports.id, id));
  if (!report) throw new ApiError(404, 'NOT_FOUND', 'That report no longer exists.');
  return report;
}

/** Joining and answering count on a group's lead, and only while the report stands. */
function checkStillCounts(report: { mergedInto: string | null; status: string }) {
  const { mergedInto, status } = report;
  if (mergedInto) {
    throw new ApiError(
      409,
      'MERGED',
      `This report was combined with ${mergedInto}. Open ${mergedInto} instead.`,
      { mergedInto },
    );
  }
  if (status === 'removed') {
    throw new ApiError(409, 'REMOVED', 'LGU staff removed this report.');
  }
}

const description = z.string().trim().max(2000, 'Use at most 2,000 characters.');

const reportEdit = z
  .strictObject({ description, danger: z.boolean() })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, 'Nothing to change.');

const newReport = z.strictObject({
  /** Made by the app, so sending again after a lost connection doesn't file it twice. */
  id: z.string().regex(/^AY-[A-HJ-NP-Z2-9]{8}$/, 'Use an id like AY-7KQ2MXP4.'),
  category: z.enum(categories),
  description,
  danger: z.boolean(),
  street: requiredLine('street'),
  area: requiredLine('area'),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().min(0),
  /** The similar report they saw and said is a different problem (FR-10). */
  differentFrom: z.string().optional(),
});

export const reportRoutes = new Hono<AppEnv>()
  // shortcut: sends every open report in the city, about 500 bytes each; filter by the map's area
  // once there are more than about 1,000.
  .get('/', async (c) => {
    const open = await selectReports(c.get('db'), c.get('user')?.id)
      // Merged reports are shown through the group they were merged into.
      .where(and(inArray(reports.status, openStatuses), isNull(reports.mergedInto)))
      .orderBy(desc(reports.createdAt));
    return c.json({ reports: open.map((report) => withThumbnail(c, report)) });
  })

  /** Everything the caller filed or joined, closed and merged ones included. */
  .get('/mine', requireUser, async (c) => {
    const { id } = c.get('user')!;
    const mine = await selectReports(c.get('db'), id)
      .where(eq(supporters.userId, id))
      .orderBy(desc(reports.createdAt));
    return c.json({ reports: mine.map((report) => withThumbnail(c, report)) });
  })

  .get('/:id', async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const report = await findReport(db, c.req.param('id'), user?.id);
    if (report.status === 'removed' && !report.mine && (!user || user.role === 'resident')) {
      throw new ApiError(404, 'NOT_FOUND', 'That report no longer exists.');
    }
    const answer =
      user &&
      (await db.query.confirmations.findFirst({
        where: and(eq(confirmations.reportId, report.id), eq(confirmations.userId, user.id)),
      }));
    const photos = await listPhotos(db, eq(reports.id, report.id));
    return c.json({
      ...withThumbnail(c, report),
      myAnswer: answer?.value ?? null,
      photos: photos.map(({ id, key, position, userId, createdAt }) => ({
        id,
        url: photoUrl(c, key),
        position,
        mine: userId === user?.id,
        createdAt,
      })),
    });
  })

  .post('/', requireUser, jsonBody(newReport), async (c) => {
    const user = c.get('user')!;
    const { differentFrom, ...fields } = c.req.valid('json');
    const { created, report } = await c.get('db').transaction(async (tx) => {
      const idOf = async (id: string) =>
        (
          await tx
            .select({ id: reports.id, reporterId: reports.reporterId })
            .from(reports)
            .where(eq(reports.id, id))
        ).at(0);

      const existing = await idOf(fields.id);
      if (existing && existing.reporterId !== user.id) {
        throw new ApiError(409, 'ID_TAKEN', 'That id is taken. Send the report with a new one.');
      }
      if (!existing) {
        await tx.insert(reports).values({
          ...fields,
          title: `${categoryLabels[fields.category]} on ${fields.street}`,
          reporterId: user.id,
          // Only a hint, so a report that has since been deleted shouldn't stop this one.
          differentFrom: differentFrom && (await idOf(differentFrom))?.id,
        });
        await tx.insert(supporters).values({ reportId: fields.id, userId: user.id });
      }
      return { created: !existing, report: await findReport(tx, fields.id, user.id) };
    });
    return c.json(withThumbnail(c, report), created ? 201 : 200);
  })

  .patch('/:id', requireUser, jsonBody(reportEdit), async (c) => {
    const user = c.get('user')!;
    const id = c.req.param('id');
    const report = await c.get('db').transaction(async (tx) => {
      await findReport(tx, id, user.id);
      const changed = await tx
        .update(reports)
        .set(c.req.valid('json'))
        .where(and(eq(reports.id, id), eq(reports.reporterId, user.id)))
        .returning({ id: reports.id });
      if (changed.length === 0) {
        throw new ApiError(403, 'FORBIDDEN', 'Only the person who filed a report can edit it.');
      }
      return findReport(tx, id, user.id);
    });
    return c.json(withThumbnail(c, report));
  })

  /** "Looks the same": adds the caller to a report. Joining twice changes nothing. */
  .post('/:id/join', requireUser, async (c) => {
    const user = c.get('user')!;
    const id = c.req.param('id');
    const report = await c.get('db').transaction(async (tx) => {
      const before = await findReport(tx, id, user.id);
      if (before.mine) return before;
      checkStillCounts(before);
      if (before.status === 'resolved') {
        // The staff queue hides resolved reports, so nobody would see it came back.
        throw new ApiError(409, 'RESOLVED', 'This was already fixed. File it as a new report.');
      }
      await tx.insert(supporters).values({ reportId: id, userId: user.id, saidSame: true });
      await tx
        .update(reports)
        .set({ reportCount: sql`${reports.reportCount} + 1` })
        .where(eq(reports.id, id));
      return findReport(tx, id, user.id);
    });
    return c.json(withThumbnail(c, report));
  })

  /** "Is it still there?" (FR-11). One answer per person, which can't be changed. */
  .post(
    '/:id/confirm',
    requireUser,
    jsonBody(z.strictObject({ value: z.enum(confirmationValues) })),
    async (c) => {
      const user = c.get('user')!;
      const id = c.req.param('id');
      const { value } = c.req.valid('json');
      const report = await c.get('db').transaction(async (tx) => {
        checkStillCounts(await findReport(tx, id, user.id));
        const added = await tx
          .insert(confirmations)
          .values({ reportId: id, userId: user.id, value })
          .onConflictDoNothing()
          .returning({ value: confirmations.value });
        if (added.length === 0) {
          throw new ApiError(
            409,
            'ALREADY_ANSWERED',
            'You’ve already told the LGU about this issue.',
          );
        }
        await tx
          .update(reports)
          .set(
            value === 'fixed'
              ? { confirmFixed: sql`${reports.confirmFixed} + 1` }
              : { confirmStillThere: sql`${reports.confirmStillThere} + 1` },
          )
          .where(eq(reports.id, id));
        return findReport(tx, id, user.id);
      });
      return c.json({ ...withThumbnail(c, report), myAnswer: value });
    },
  )

  /** "LGU marked this fixed. Is it?" Answered once, by anyone who filed or joined the report. */
  .post(
    '/:id/answer-fix',
    requireUser,
    jsonBody(z.strictObject({ fixed: z.boolean() })),
    async (c) => {
      const user = c.get('user')!;
      const id = c.req.param('id');
      const { fixed } = c.req.valid('json');
      const change = await c.get('db').transaction(async (tx) => {
        const before = await findReport(tx, id, user.id);
        if (!before.mine) {
          throw new ApiError(403, 'FORBIDDEN', 'Only people who reported this can answer.');
        }
        if (before.status !== 'resolved' || !before.awaitingConfirmation) {
          throw new ApiError(
            409,
            'NOT_AWAITING_ANSWER',
            'This report isn’t waiting for an answer.',
          );
        }
        await tx
          .update(reports)
          .set({
            awaitingConfirmation: false,
            ...(!fixed && { status: 'in_progress', statusNote: REOPEN_NOTE, resolvedAt: null }),
          })
          .where(eq(reports.id, id));
        return { before, after: await findReport(tx, id, user.id) };
      });
      await announce(c, [change]);
      return c.json(withThumbnail(c, change.after));
    },
  );
