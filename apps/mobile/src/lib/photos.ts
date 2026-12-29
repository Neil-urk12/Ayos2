import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

/**
 * Photos are shrunk before they're sent: to 1024 px on the longest side, and a 240 px thumbnail of the
 * reporter's first photo, so that lists and the map don't load every full photo.
 */

/** What the API accepts: MAX_PHOTO_BYTES and MAX_THUMBNAIL_BYTES in apps/api/src/photos.ts. */
const MAX_PHOTO_BYTES = 675_000;
const MAX_THUMBNAIL_BYTES = 45_000;

const PHOTO_SIDE = 1024;
const THUMBNAIL_SIDE = 240;

type LocalPhoto = { uri: string; width?: number; height?: number };

/** The picker's size, or the decoded size when it reported 0 (so small photos aren't enlarged). */
async function sizeOf(photo: LocalPhoto): Promise<{ width: number; height: number }> {
  if (photo.width && photo.height) return { width: photo.width, height: photo.height };
  const probe = await ImageManipulator.manipulate(photo.uri).renderAsync();
  try {
    return { width: probe.width, height: probe.height };
  } finally {
    probe.release();
  }
}

/** Resizes so the longest side is at most `side`, then encodes as a JPEG of at most `maxBytes`. */
async function encode(photo: LocalPhoto, side: number, maxBytes: number): Promise<Uint8Array> {
  const { width, height } = await sizeOf(photo);
  const context = ImageManipulator.manipulate(photo.uri);
  if (Math.max(width, height) > side) {
    context.resize(width >= height ? { width: side } : { height: side });
  }
  const image = await context.renderAsync();
  try {
    // Lower the quality until it fits; a busy 1024 px photo is usually 150–400 KB at 0.6.
    for (const compress of [0.6, 0.45, 0.3, 0.2]) {
      const { base64 } = await image.saveAsync({ format: SaveFormat.JPEG, compress, base64: true });
      // Decoded here, because that works the same on phones and in browsers. Reading the saved file
      // doesn't, and would take another package.
      const bytes = Uint8Array.from(atob(base64 ?? ''), (char) => char.charCodeAt(0));
      if (bytes.length > 0 && bytes.length <= maxBytes) return bytes;
    }
  } finally {
    image.release();
  }
  throw new Error('The photo is too large to save, even after shrinking it.');
}

export const encodePhoto = (photo: LocalPhoto) => encode(photo, PHOTO_SIDE, MAX_PHOTO_BYTES);
export const encodeThumbnail = (photo: LocalPhoto) =>
  encode(photo, THUMBNAIL_SIDE, MAX_THUMBNAIL_BYTES);
