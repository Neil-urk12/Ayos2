import { and, eq, or } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import type { AppEnv } from '../app.ts';
import type { Database, Transaction } from '../db/client.ts';
import { embeddings, imageScores, photos, reports, supporters } from '../db/schema.ts';
import { loggable } from '../errors.ts';
import { ApiError } from '../http.ts';
import { requireUser } from '../permissions.ts';
import { failCheck } from '../photo-check.ts';
import {
  isJpeg,
  MAX_PHOTO_BYTES,
  MAX_THUMBNAIL_BYTES,
  newKey,
  PHOTOS_PER_PERSON,
  photoUrl,
} from '../photos.ts';

/*
 * Report photos: files in R2, and rows in the database that say whose they are. A file is saved
 * before its row and deleted after it, so a row always has its file. A file left without a row is
 * deleted by a job.
 *
 * When a transaction fails, its changes may have been saved all the same: the connection can be lost
 * just after. So whatever should follow them is then sent as jobs, which look at what was saved.
 */

type C = Context<AppEnv>;

/** How long jobs wait after a failed transaction, so that it's over by the time they look. */
const AFTER_FAILURE_SECONDS = 60;

const photoExists = () =>
  new ApiError(409, 'PHOTO_EXISTS', 'You’ve already added photos to this report.');

const maxSize = (bytes: number) =>
  bodyLimit({
    maxSize: bytes,
    onError: () => {
      throw new ApiError(413, 'TOO_LARGE', 'The photo is too large to save.');
    },
  });

async function readJpeg(c: C) {
  const file = new Uint8Array(await c.req.arrayBuffer());
  if (!isJpeg(file)) throw new ApiError(400, 'NOT_A_JPEG', 'Only JPEG photos can be added.');
  return file;
}

/** A report's reporter and thumbnail, and whether `userId` filed or joined it. */
async function findReport(db: Database | Transaction, id: string, userId: string) {
  const [report] = await db
    .select({
      reporterId: reports.reporterId,
      thumbnailKey: reports.thumbnailKey,
      supporter: supporters.userId,
    })
    .from(reports)
    .leftJoin(supporters, and(eq(supporters.reportId, reports.id), eq(supporters.userId, userId)))
    .where(eq(reports.id, id));
  if (!report) throw new ApiError(404, 'NOT_FOUND', 'That report no longer exists.');
  return report;
}

/** The thumbnail is made from the reporter's first photo, and staff delete it by deleting that. */
async function requireFirstPhoto(db: Database | Transaction, reportId: string, userId: string) {
  const photo = await db.query.photos.findFirst({
    where: (t) => and(eq(t.reportId, reportId), eq(t.userId, userId), eq(t.position, 0)),
  });
  if (!photo) throw new ApiError(409, 'NO_PHOTO', 'Add a photo to this report first.');
}

/** Saves a file in R2, then what points to it in the database. */
async function saveFile<Result>(
  c: C,
  reportId: string,
  file: Uint8Array,
  saveRow: (tx: Transaction, key: string) => Promise<Result>,
) {
  const key = newKey();
  try {
    // Inside, because R2 may have saved the file even if this fails.
    await c.get('files').put(key, file, { httpMetadata: { contentType: 'image/jpeg' } });
    return await c.get('db').transaction((tx) => saveRow(tx, key));
  } catch (error) {
    await deleteLater(c, reportId, key, AFTER_FAILURE_SECONDS);
    throw error;
  }
}

/** Deletes files whose rows are gone. */
async function deleteFiles(c: C, reportId: string, keys: (string | null)[]) {
  for (const key of keys) {
    if (!key) continue;
    try {
      await c.get('files').delete(key);
    } catch (error) {
      console.error(`[photos] Couldn’t delete ${key}; trying again later:`, loggable(error));
      await deleteLater(c, reportId, key, 10);
    }
  }
}

async function deleteLater(c: C, reportId: string, key: string, delaySeconds: number) {
  try {
    await c.get('jobs').send({ type: 'delete-file', reportId, key }, { delaySeconds });
  } catch (error) {
    console.error(`[photos] ${key} is unused but wasn’t deleted from R2:`, loggable(error));
  }
}

/** Clears what a photo check found. */
async function clearCheck(tx: Transaction, reportId: string) {
  await tx.delete(embeddings).where(eq(embeddings.reportId, reportId));
  await tx
    .delete(imageScores)
    .where(or(eq(imageScores.reportId, reportId), eq(imageScores.otherId, reportId)));
}

export const photoRoutes = new Hono<AppEnv>()
  /**
   * Adds one of the caller's photos, the JPEG as the body. Photos can't be replaced: staff may
   * already have acted on them. Sending the same one again changes nothing, so the app can do that
   * when it got no answer. The reporter's first photo starts the photo check.
   */
  .put('/:id/photos/:position', requireUser, maxSize(MAX_PHOTO_BYTES), async (c) => {
    const { id: userId } = c.get('user')!;
    const reportId = c.req.param('id');
    const position = Number(c.req.param('position'));
    if (!Number.isInteger(position) || position < 0 || position >= PHOTOS_PER_PERSON) {
      throw new ApiError(400, 'INVALID', `You can add up to ${PHOTOS_PER_PERSON} photos.`);
    }
    const file = await readJpeg(c);

    // Checked before saving the file, so strangers can't fill the bucket.
    const db = c.get('db');
    const report = await findReport(db, reportId, userId);
    if (!report.supporter) {
      throw new ApiError(403, 'FORBIDDEN', 'Only people who reported this can add photos.');
    }
    const place = { reportId, userId, position };
    const taken = await db.query.photos.findFirst({
      where: (t) => and(eq(t.reportId, reportId), eq(t.userId, userId), eq(t.position, position)),
    });
    if (taken) {
      const saved = await c.get('files').get(taken.key);
      if (!saved || !Buffer.from(await saved.arrayBuffer()).equals(file)) throw photoExists();
      const { id, key, createdAt } = taken;
      return c.json({ id, url: photoUrl(c, key), position, mine: true, createdAt });
    }

    const startsCheck = report.reporterId === userId && position === 0;
    let photoId: string | undefined;
    const saving = saveFile(c, reportId, file, async (tx, key) => {
      // The report may have gone meanwhile, or the same photo may have been sent twice at once.
      await findReport(tx, reportId, userId);
      const [added] = await tx
        .insert(photos)
        .values({ id: crypto.randomUUID(), ...place, key })
        .onConflictDoNothing()
        .returning();
      if (!added) throw photoExists();
      photoId = added.id;
      if (startsCheck) {
        await clearCheck(tx, reportId);
        // Pending first: if the check never runs, the dashboard sees it time out.
        await tx
          .update(reports)
          .set({
            analysisStatus: 'pending',
            analysisError: null,
            analysisUpdatedAt: added.createdAt,
            analysisCheckedBy: null,
          })
          .where(eq(reports.id, reportId));
      }
      return added;
    });
    const photo = await saving.catch(async (error: unknown) => {
      if (startsCheck && photoId) {
        await startCheck(c, { reportId, photoId }, AFTER_FAILURE_SECONDS);
      }
      throw error;
    });

    if (startsCheck) await startCheck(c, { reportId, photoId: photo.id });
    const { id, key, createdAt } = photo;
    return c.json({ id, url: photoUrl(c, key), position, mine: true, createdAt }, 201);
  })

  /**
   * Sets the small copy of the reporter's first photo that lists and the map show. That photo has to
   * be there already.
   */
  .put('/:id/thumbnail', requireUser, maxSize(MAX_THUMBNAIL_BYTES), async (c) => {
    const { id: userId } = c.get('user')!;
    const reportId = c.req.param('id');
    const file = await readJpeg(c);
    const { reporterId } = await findReport(c.get('db'), reportId, userId);
    if (reporterId !== userId) {
      throw new ApiError(403, 'FORBIDDEN', 'Only the person who filed a report can do that.');
    }
    // Before saving the file, and again below in case the photo is deleted meanwhile.
    await requireFirstPhoto(c.get('db'), reportId, userId);

    let oldKey: string | null = null;
    const saving = saveFile(c, reportId, file, async (tx, newThumbnail) => {
      const before = await findReport(tx, reportId, userId);
      await requireFirstPhoto(tx, reportId, userId);
      oldKey = before.thumbnailKey;
      await tx.update(reports).set({ thumbnailKey: newThumbnail }).where(eq(reports.id, reportId));
      return newThumbnail;
    });
    const key = await saving.catch(async (error: unknown) => {
      if (oldKey) await deleteLater(c, reportId, oldKey, AFTER_FAILURE_SECONDS);
      throw error;
    });
    await deleteFiles(c, reportId, [oldKey]);
    return c.json({ thumbnailUrl: photoUrl(c, key) });
  })

  /**
   * Deletes a photo; for whoever added it, and staff. The thumbnail and the photo check are made
   * from the reporter's first photo, so they go with it.
   */
  .delete('/:id/photos/:photoId', requireUser, async (c) => {
    const user = c.get('user')!;
    const reportId = c.req.param('id');
    let keys: string[] = [];
    const deleting = c.get('db').transaction(async (tx) => {
      const [photo] = await tx
        .select()
        .from(photos)
        .where(and(eq(photos.id, c.req.param('photoId')), eq(photos.reportId, reportId)));
      if (!photo) throw new ApiError(404, 'NOT_FOUND', 'That photo no longer exists.');
      if (photo.userId !== user.id && user.role === 'resident') {
        throw new ApiError(403, 'FORBIDDEN', 'You can only delete your own photos.');
      }
      keys = [photo.key];
      await tx.delete(photos).where(eq(photos.id, photo.id));
      const report = await findReport(tx, reportId, user.id);
      if (photo.userId !== report.reporterId || photo.position !== 0) return;
      if (report.thumbnailKey) keys.push(report.thumbnailKey);
      await clearCheck(tx, reportId);
      await tx
        .update(reports)
        .set({
          thumbnailKey: null,
          analysisStatus: null,
          analysisError: null,
          analysisUpdatedAt: null,
          analysisCheckedBy: null,
        })
        .where(eq(reports.id, reportId));
    });
    await deleting.catch(async (error: unknown) => {
      for (const key of keys) await deleteLater(c, reportId, key, AFTER_FAILURE_SECONDS);
      throw error;
    });
    await deleteFiles(c, reportId, keys);
    return c.body(null, 204);
  });

/** Queues the check. The photo is saved either way, so a queue that's down doesn't fail the upload. */
async function startCheck(c: C, check: { reportId: string; photoId: string }, delaySeconds = 0) {
  try {
    await c.get('jobs').send({ type: 'check-photo', ...check }, { delaySeconds });
  } catch (error) {
    console.error(`[photos] Couldn’t queue the check for ${check.reportId}:`, loggable(error));
    // If this fails too, the report stays pending, and the dashboard sees it time out.
    await failCheck(c.get('db'), check).catch((failure: unknown) => {
      console.error(loggable(failure));
    });
  }
}

/**
 * The files themselves, for anyone with the URL. Always sent as a JPEG that browsers mustn't
 * second-guess, or an upload could run as a page on this address. Only looks for names newKey makes.
 */
export const photoFileRoutes = new Hono<AppEnv>().get('/:key{[0-9a-f-]{36}\\.jpg}', async (c) => {
  const file = await c.get('files').get(c.req.param('key'));
  if (!file) return c.notFound();
  return c.body(await file.arrayBuffer(), 200, {
    'content-type': 'image/jpeg',
    'x-content-type-options': 'nosniff',
    // A file never changes: a new photo gets a new name.
    'cache-control': 'public, max-age=31536000, immutable',
  });
});
