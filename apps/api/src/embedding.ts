/*
 * Turns photos into vectors that are close together when the photos look alike. Uses EmbeddingGemma
 * 2 on Workers AI, which takes images as data URIs and answers with 768 numbers for each.
 */

export const EMBEDDING_MODEL = '@cf/google/embeddinggemma-2';
const DIMENSIONS = 768;
/**
 * Workers AI can keep a request waiting when it's busy, and the jobs behind this one wait too. Up to
 * 5 checks can run out of time in a row and still be marked as failed within the 5 minutes.
 */
const TIMEOUT_MS = 10_000;

/** The part of the Workers AI binding this uses. Its types don't have this model yet. */
export type Ai = {
  run(
    model: string,
    input: Record<string, unknown>,
    options: { signal: AbortSignal },
  ): Promise<unknown>;
};

/** A photo as a vector of length 1. */
export async function embedPhoto(ai: Ai, jpeg: Uint8Array): Promise<Float32Array> {
  const url = `data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}`;
  const input = {
    messages: [[{ role: 'user', content: [{ type: 'image_url', image_url: { url } }] }]],
    dimensions: DIMENSIONS,
  };
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const answer = (await ai.run(EMBEDDING_MODEL, input, { signal })) as {
    data?: { embedding?: number[] }[];
  };
  const vector = Float32Array.from(answer.data?.[0]?.embedding ?? []);
  const length = Math.hypot(...vector);
  // Also catches NaN, which would otherwise spread into every score.
  if (vector.length !== DIMENSIONS || !(length > 0 && length < Infinity)) {
    throw new Error(`${EMBEDDING_MODEL} didn’t return a vector of ${DIMENSIONS} numbers.`);
  }
  return vector.map((value) => value / length);
}

/** How alike two photos are: 0 for unrelated, 1 for the same picture. */
export function similarity(a: Float32Array, b: Float32Array): number {
  const cosine = a.reduce((sum, value, i) => sum + value * b[i], 0);
  return Math.min(1, Math.max(0, cosine));
}

/** Vectors as the database stores them: little-endian float32s. */
export const toBlob = (vector: Float32Array) =>
  Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
/** Copies, because a Float32Array has to start at a multiple of 4 bytes and a Buffer may not. */
export const fromBlob = (blob: Uint8Array) => new Float32Array(new Uint8Array(blob).buffer);
