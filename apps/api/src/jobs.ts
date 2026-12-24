import { and, eq, or } from 'drizzle-orm';

import type { Database } from './db/client.ts';
import { photos, reports } from './db/schema.ts';
import type { Ai } from './embedding.ts';
import { loggable } from './errors.ts';
import { checkReceipts, notify, type Announcement } from './notifications.ts';
import { checkPhoto, failCheck, type PhotoCheck } from './photo-check.ts';
import type { Files } from './photos.ts';

/** Work that happens after a request is answered, sent through a Cloudflare Queue. */
export type Job =
  | ({ type: 'check-photo' } & PhotoCheck)
  /** Deletes a file in R2 that `reportId` no longer uses. */
  | { type: 'delete-file'; reportId: string; key: string }
  | ({ type: 'notify' } & Announcement)
  /** Looks up whether notifications arrived; `receipts` has each one's push token by its id. */
  | { type: 'check-receipts'; receipts: Record<string, string> };

/** The part of the queue this uses. */
export type Jobs = { send(job: Job, options?: { delaySeconds: number }): Promise<unknown> };

type Message = {
  body: Job;
  /** 1 the first time. */
  attempts: number;
  ack(): void;
  retry(options: { delaySeconds: number }): void;
};

type Tools = { db: Database; files: Files; ai: Ai; jobs: Jobs; expoToken: string | undefined };

/**
 * The waits between them add up to 70 seconds, so that staff usually hear of a failed check within
 * the 5 minutes.
 */
const CHECK_ATTEMPTS = 4;

export async function runJobs(messages: readonly Message[], tools: Tools) {
  // One at a time. A Worker can only wait for 6 answers at once, so with more jobs than that, the
  // ones waiting for the database's write lock could keep the one that has it from finishing.
  for (const message of messages) {
    const { body: job, attempts } = message;
    try {
      await runJob(job, attempts, tools);
      message.ack();
    } catch (error) {
      const about = 'reportId' in job ? ` for ${job.reportId}` : '';
      console.error(`[jobs] ${job.type}${about} failed:`, loggable(error));
      message.retry({ delaySeconds: 10 * 2 ** (attempts - 1) });
    }
  }
}

async function runJob(job: Job, attempts: number, tools: Tools) {
  if (job.type === 'delete-file') return deleteUnusedFile(tools, job);
  if (job.type === 'notify') return notify(tools, job);
  if (job.type === 'check-receipts') return checkReceipts(tools, job);
  try {
    await checkPhoto(tools, job);
  } catch (error) {
    if (attempts < CHECK_ATTEMPTS) throw error;
    console.error(`[jobs] Gave up on the photo of ${job.reportId}:`, loggable(error));
    await failCheck(tools.db, job);
  }
}

/** Looks first: when saving a photo seemed to fail, the database may have saved it after all. */
async function deleteUnusedFile(
  { db, files }: Tools,
  { reportId, key }: { reportId: string; key: string },
) {
  const [used] = await db
    .select({ id: reports.id })
    .from(reports)
    .leftJoin(photos, eq(photos.key, key))
    .where(and(eq(reports.id, reportId), or(eq(reports.thumbnailKey, key), eq(photos.key, key))));
  if (!used) await files.delete(key);
}
