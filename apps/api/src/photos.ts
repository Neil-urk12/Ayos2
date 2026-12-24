import { and, eq, type SQL } from 'drizzle-orm';
import type { Context } from 'hono';

import type { Database } from './db/client.ts';
import { photos, reports, supporters } from './db/schema.ts';

/*
 * Report photos. The app shrinks them first: photos to 1024 px on the longest side, and a 240 px
 * thumbnail of the reporter's first photo, so that lists don't load every full photo.
 */

/** The same sizes as the 900,000 and 60,000 character data URIs the app made for Firestore. */
export const MAX_PHOTO_BYTES = 675_000;
export const MAX_THUMBNAIL_BYTES = 45_000;
export const PHOTOS_PER_PERSON = 3;

/** The part of an R2 bucket this uses. */
export type Files = {
  put(
    key: string,
    file: Uint8Array,
    options: { httpMetadata: { contentType: string } },
  ): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(key: string): Promise<void>;
};

/** Files have random names, so a URL can't be guessed: anyone who has one can open it. */
export const newKey = () => `${crypto.randomUUID()}.jpg`;

export const photoUrl = (c: Context, key: string) =>
  new URL(`/photos/${key}`, c.req.url).toString();

/** A report as the API sends it, with its thumbnail's URL instead of the R2 key. */
export function withThumbnail<Report extends { thumbnailKey: string | null }>(
  c: Context,
  { thumbnailKey, ...report }: Report,
) {
  return { ...report, thumbnailUrl: thumbnailKey && photoUrl(c, thumbnailKey) };
}

/** Photos of the matching reports, in the order people filed or joined them. */
export const listPhotos = (db: Database, where: SQL | undefined) =>
  db
    .select({
      id: photos.id,
      reportId: photos.reportId,
      userId: photos.userId,
      position: photos.position,
      key: photos.key,
      createdAt: photos.createdAt,
    })
    .from(photos)
    .innerJoin(reports, eq(reports.id, photos.reportId))
    .innerJoin(
      supporters,
      and(eq(supporters.reportId, photos.reportId), eq(supporters.userId, photos.userId)),
    )
    .where(where)
    .orderBy(reports.createdAt, reports.id, supporters.joinedAt, photos.userId, photos.position);

/**
 * Whether these bytes are a JPEG: it reads the segments up to the image data, which must include a
 * frame header with a size. Checking only the first bytes would let any file through behind them.
 */
export function isJpeg(file: Uint8Array): boolean {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.length < 4 || view.getUint16(0) !== 0xffd8) return false;
  let hasFrame = false;
  let at = 2;
  while (at + 4 <= file.length) {
    if (file[at] !== 0xff) return false;
    const marker = file[at + 1];
    // Markers may be padded with extra 0xff bytes.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const end = at + 2 + view.getUint16(at + 2);
    // Start of scan: the compressed image follows.
    if (marker === 0xda) return hasFrame && end < file.length;
    // Start of frame, C0 to CF, except for three that mean something else.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (end > file.length || end < at + 10) return false;
      hasFrame = view.getUint16(at + 5) > 0 && view.getUint16(at + 7) > 0;
    }
    at = end;
  }
  return false;
}
