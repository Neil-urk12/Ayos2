import { and, eq, getTableColumns, inArray, max, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';

import type { AppEnv } from '../app.ts';
import { duplicateSuggestions, imageScores, notDuplicateOf, reports } from '../db/schema.ts';
import { distanceMeters } from '../distance.ts';
import { duplicateDecisions, REOPEN_NOTE } from '../domain.ts';
import { inGroup, requireLead } from '../groups.ts';
import { ApiError, jsonBody } from '../http.ts';
import { announce } from '../notifications.ts';
import { requireStaff } from '../permissions.ts';
import { withThumbnail } from '../photos.ts';

/*
 * Duplicate review: what staff decide about a match the dashboard suggests, and undoing a merge.
 * `:id` is a lead's, as in the rest of the staff routes. Both answer with the reports they changed.
 *
 * Every decision is kept with its evidence, for evaluating the suggestions. The dashboard works out
 * the combined score, so it sends that; the rest comes from the database.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const review = z.strictObject({
  /** The group it was suggested to be a duplicate of. */
  groupId: z.string(),
  decision: z.enum(duplicateDecisions),
  combinedScore: z.number().min(0).max(1),
});

/** How many of a report's count came from reports merged into it. */
const mergedCount = sql<number>`(select coalesce(sum(child.report_count), 0) from ${reports} child where child.merged_into = ${reports}.id)`;

/** Whether staff said a report isn't a duplicate of the group, or of one that was merged into it. */
const wasRejected = (groupId: string) =>
  sql<number>`exists (select 1 from ${notDuplicateOf} rejected join ${reports} other on other.id = rejected.group_id where rejected.report_id = ${reports}.id and coalesce(other.merged_into, other.id) = ${groupId})`;

export const duplicateRoutes = new Hono<AppEnv>()
  .use(requireStaff)

  /** Merges the report into the group, or says that it's a different problem or a recurrence. */
  .post('/:id/duplicate-decision', jsonBody(review), async (c) => {
    const id = c.req.param('id');
    const staffId = c.get('user')!.id;
    const { groupId, decision, combinedScore } = c.req.valid('json');
    if (groupId === id) {
      throw new ApiError(400, 'INVALID', 'A report can’t be a duplicate of itself.', {
        field: 'groupId',
      });
    }

    const changed = await c.get('db').transaction(async (tx) => {
      const found = await tx
        .select({ ...getTableColumns(reports), mergedCount, wasRejected: wasRejected(groupId) })
        .from(reports)
        .where(inArray(reports.id, [id, groupId]));
      // Done already: a colleague was first, or the answer to the first try got lost.
      if (
        decision === 'confirmed' &&
        found.some((row) => row.id === id && row.mergedInto === groupId)
      ) {
        return [];
      }
      const [report, group] = [id, groupId].map((wanted) => {
        const lead = requireLead(
          found.find((row) => row.id === wanted),
          wanted,
        );
        if (lead.status === 'removed') {
          throw new ApiError(409, 'REMOVED', `${wanted} was removed.`);
        }
        return lead;
      });
      // A colleague decided first, and the page doesn't show that yet, or it wouldn't suggest the pair.
      // Going ahead would undo their decision without anyone noticing.
      const { recurrenceOf } = report;
      if (report.wasRejected && decision !== 'rejected') {
        throw new ApiError(
          409,
          'REVIEWED',
          `${id} has already been marked as not a duplicate of ${groupId}.`,
        );
      }
      // It can be a duplicate of one group and a recurrence of another, but not of two.
      if (recurrenceOf && (decision === 'recurrence') !== (recurrenceOf === groupId)) {
        throw new ApiError(
          409,
          'REVIEWED',
          `${id} has already been marked as a recurrence of ${recurrenceOf}.`,
        );
      }
      if (decision === 'confirmed') {
        // Its reporter would be told it's fixed, with no way to say that it isn't.
        if (group.status === 'resolved') {
          throw new ApiError(
            409,
            'RESOLVED',
            `${groupId} is resolved. Mark ${id} as a recurrence instead.`,
          );
        }
        if (report.status === 'resolved') {
          throw new ApiError(409, 'RESOLVED', `${id} is resolved, so it can’t be merged.`);
        }
      }

      const bestScore = tx
        .select({ score: max(imageScores.score) })
        .from(imageScores)
        .innerJoin(reports, eq(reports.id, imageScores.otherId))
        .where(and(eq(imageScores.reportId, id), inGroup(groupId)));
      const evidence = {
        decision,
        unmerged: false,
        imageSimilarity: sql`${bestScore}`,
        distanceMetres: Math.round(distanceMeters(report, group)),
        timeGapDays: Math.floor(
          Math.abs(report.createdAt.getTime() - group.createdAt.getTime()) / DAY_MS,
        ),
        combinedScore,
        reviewedBy: staffId,
        reviewedAt: new Date(),
      };
      await tx
        .insert(duplicateSuggestions)
        .values({ reportId: id, groupId, ...evidence })
        .onConflictDoUpdate({
          target: [duplicateSuggestions.reportId, duplicateSuggestions.groupId],
          set: evidence,
        });

      if (decision === 'rejected') {
        await tx.insert(notDuplicateOf).values({ reportId: id, groupId }).onConflictDoNothing();
        return [];
      }
      if (decision === 'recurrence') {
        return tx
          .update(reports)
          .set({ recurrenceOf: groupId })
          .where(eq(reports.id, id))
          .returning();
      }

      // From now on its reporters see what the group's do. verifiedAt stays the report's own.
      const follow = {
        mergedInto: groupId,
        status: group.status,
        // The reopening note is for the person who said it's still broken.
        ...(group.statusNote &&
          group.statusNote !== REOPEN_NOTE && { statusNote: group.statusNote }),
        ...(group.assignedTo && { assignedTo: group.assignedTo }),
        // A report merged earlier can still be resolved when its lead was reopened by a reporter.
        resolvedAt: null,
        awaitingConfirmation: false,
      };
      const merged = await tx
        .update(reports)
        .set({
          ...follow,
          mergeScore: combinedScore,
          mergedBy: staffId,
          mergedAt: new Date(),
          preMerge: {
            status: report.status,
            statusNote: report.statusNote,
            verifiedAt: report.verifiedAt && report.verifiedAt.getTime(),
            assignedTo: report.assignedTo,
          },
          // Without the reports merged into it, which move to the group in their own right.
          reportCount: report.reportCount - report.mergedCount,
        })
        .where(eq(reports.id, id))
        .returning();
      // They keep who merged them and what they had before.
      const moved =
        report.mergedCount > 0
          ? await tx.update(reports).set(follow).where(eq(reports.mergedInto, id)).returning()
          : [];
      const grown = await tx
        .update(reports)
        .set({ reportCount: group.reportCount + report.reportCount })
        .where(eq(reports.id, groupId))
        .returning();
      return [...grown, ...merged, ...moved];
    });
    // The only news is which group a report is in now.
    await announce(
      c,
      changed.map((report) => ({ before: { ...report, mergedInto: null }, after: report })),
    );
    return c.json({ reports: changed.map((report) => withThumbnail(c, report)) });
  })

  /**
   * Makes a merged report its own group again, as it was before the merge. Reports that were merged
   * into it before then stay in this group; they can be unmerged too.
   */
  .post('/:id/unmerge', jsonBody(z.strictObject({ reportId: z.string() })), async (c) => {
    const groupId = c.req.param('id');
    const { reportId } = c.req.valid('json');
    const { before, group, split } = await c.get('db').transaction(async (tx) => {
      const [report] = await tx.select().from(reports).where(eq(reports.id, reportId));
      if (!report) throw new ApiError(404, 'NOT_FOUND', 'That report no longer exists.');
      // Someone else may have unmerged it already. Taking its count off twice would be wrong.
      if (report.mergedInto !== groupId) {
        throw new ApiError(409, 'NOT_MERGED', `${reportId} is no longer merged into ${groupId}.`);
      }
      const { preMerge } = report;
      const [split] = await tx
        .update(reports)
        .set({
          mergedInto: null,
          mergeScore: null,
          mergedBy: null,
          mergedAt: null,
          preMerge: null,
          ...(preMerge && {
            status: preMerge.status,
            statusNote: preMerge.statusNote,
            assignedTo: preMerge.assignedTo,
            verifiedAt: preMerge.verifiedAt === null ? null : new Date(preMerge.verifiedAt),
            // These can only have come from the group: resolved and removed reports aren't merged.
            resolvedAt: null,
            awaitingConfirmation: false,
            preRemoval: null,
            removedBy: null,
          }),
        })
        .where(eq(reports.id, reportId))
        .returning();
      const group = await tx
        .update(reports)
        .set({ reportCount: sql`${reports.reportCount} - ${report.reportCount}` })
        .where(eq(reports.id, groupId))
        .returning();

      // Don't suggest the same match again, and record that it was wrong.
      await tx.insert(notDuplicateOf).values({ reportId, groupId }).onConflictDoNothing();
      const undone = {
        decision: 'rejected' as const,
        unmerged: true,
        reviewedBy: c.get('user')!.id,
        reviewedAt: new Date(),
      };
      await tx
        .insert(duplicateSuggestions)
        .values({ reportId, groupId, ...undone })
        .onConflictDoUpdate({
          target: [duplicateSuggestions.reportId, duplicateSuggestions.groupId],
          set: undone,
        });
      return { before: report, group, split };
    });
    // Its own status is back, which can differ from the group's.
    await announce(c, [{ before, after: split }]);
    return c.json({ reports: [...group, split].map((report) => withThumbnail(c, report)) });
  });
