import { and, eq, gt, inArray, lte, ne } from 'drizzle-orm';
import type { Context } from 'hono';

import type { AppEnv } from './app.ts';
import type { Database } from './db/client.ts';
import { pushTokens, reports, supporters } from './db/schema.ts';
import { REOPEN_NOTE, statusLabels, type ReportStatus } from './domain.ts';
import { loggable } from './errors.ts';
import { ExpoError, getReceipts, MAX_MESSAGES, sendPush, type PushResult } from './expo.ts';
import type { Jobs } from './jobs.ts';

/*
 * Notifications (FR-12, FR-20) tell everyone who filed or joined a report that its status changed,
 * that staff posted an update, or that it was merged. A change is announced once it's saved, as a
 * queue job, and the job works out whose phones to send it to.
 */

/** The app creates this Android channel: STATUS_CHANNEL in apps/mobile/src/lib/notifications.ts. */
const ANDROID_CHANNEL = 'status-updates';
/** Longer texts don't fit on a phone's notification, and Google refuses more than 4 KB in all. */
const MAX_BODY = 500;
/** When Expo's docs say to look for receipts. They're kept for a day. */
const RECEIPT_DELAY_SECONDS = 15 * 60;

export type Notice = {
  reportId: string;
  title: string;
  body: string;
  /**
   * The new status or group, if that's what the notice is about. If it has changed again by the
   * time the notice would be sent, that change has a notice of its own.
   */
  status?: ReportStatus;
  mergedInto?: string;
};

/** One change by one person, which can be to several reports in a group. */
export type Announcement = {
  id: string;
  /** Who made the change. They know. */
  actorId: string;
  notices: Notice[];
  /** Phones up to this token are done by an earlier job. */
  after?: string;
  /** Phones past this token are done by another job. */
  until?: string;
};

type Report = {
  id: string;
  title: string;
  status: ReportStatus;
  statusNote: string | null;
  mergedInto: string | null;
};
export type Change = { before: Omit<Report, 'id' | 'title'>; after: Report };

/** What to tell people about a change to their report, or null if it's not worth a notification. */
export function describeChange({ before, after }: Change): Notice | null {
  const { id: reportId, title, status, statusNote: note, mergedInto } = after;
  if (mergedInto && mergedInto !== before.mergedInto) {
    return {
      reportId,
      title: `${title}: combined with ${mergedInto}`,
      body: 'LGU staff found the same problem reported by others. You’ll get its updates now.',
      mergedInto,
    };
  }
  // Undoing a removal or a merge puts back an old note, which people were told about before.
  const isBack =
    (before.status === 'removed' && status !== 'removed') || (before.mergedInto && !mergedInto);
  // The reopening note was written by a resident, so it isn't an update from the LGU.
  const update = isBack || note === REOPEN_NOTE ? null : note;
  if (status !== before.status) {
    const label = statusLabels[status];
    const body =
      status === 'resolved'
        ? 'The LGU marked it fixed. Is it? Open the report to confirm.'
        : update || `Status changed to ${label}.`;
    return { reportId, title: `${title}: ${label}`, body: shorten(body), status };
  }
  if (update && update !== before.statusNote) {
    return { reportId, title: `${title}: update from the LGU`, body: shorten(update) };
  }
  return null;
}

function shorten(text: string) {
  const characters = [...text];
  return characters.length > MAX_BODY ? `${characters.slice(0, MAX_BODY - 1).join('')}…` : text;
}

/**
 * Queues the notices for changes the caller made. Call it once they're saved, outside the
 * transaction. They stay saved if this fails, so that's only logged.
 */
export async function announce(c: Context<AppEnv>, changes: Change[]) {
  const notices = changes.map(describeChange).filter((notice) => notice !== null);
  if (notices.length === 0) return;
  const announcement = { id: crypto.randomUUID(), actorId: c.get('user')!.id, notices };
  try {
    // shortcut: a queue message holds 128 KB, enough for a few hundred reports in one group.
    await c.get('jobs').send({ type: 'notify', ...announcement });
  } catch (error) {
    const ids = notices.map((notice) => notice.reportId).join(', ');
    console.error(`[notifications] Nobody was told about ${ids}:`, loggable(error));
  }
}

type Tools = { db: Database; jobs: Jobs; expoToken: string | undefined };

/** Sends an announcement to up to 100 phones, and queues another job if there are more. */
export async function notify({ db, jobs, expoToken }: Tools, announcement: Announcement) {
  const { id, actorId, notices, after = '', until } = announcement;
  const byReport = new Map(notices.map((notice) => [notice.reportId, notice]));
  const rows = await db
    .select({
      token: pushTokens.token,
      reportId: reports.id,
      status: reports.status,
      mergedInto: reports.mergedInto,
    })
    // The reporter is one of the supporters.
    .from(supporters)
    .innerJoin(reports, eq(reports.id, supporters.reportId))
    .innerJoin(pushTokens, eq(pushTokens.userId, supporters.userId))
    .where(
      and(
        inArray(supporters.reportId, [...byReport.keys()]),
        ne(supporters.userId, actorId),
        gt(pushTokens.token, after),
        until ? lte(pushTokens.token, until) : undefined,
      ),
    )
    .orderBy(pushTokens.token, reports.createdAt, reports.id);

  // Once per phone, about the oldest report if they're behind several in the group.
  const phones = new Map<string, Notice>();
  for (const { token, reportId, status, mergedInto } of rows) {
    const notice = byReport.get(reportId)!;
    const outdated =
      (notice.status && notice.status !== status) ||
      (notice.mergedInto && notice.mergedInto !== mergedInto);
    if (!outdated && !phones.has(token)) phones.set(token, notice);
  }
  const messages = [...phones].slice(0, MAX_MESSAGES).map(([to, { reportId, title, body }]) => ({
    to,
    title,
    body,
    data: { reportId },
    channelId: ANDROID_CHANNEL,
    priority: 'high' as const,
    // If this job runs twice, the second notification takes the place of the first.
    tag: id,
  }));
  if (messages.length === 0) return;

  // A single request per job, so that a retry doesn't repeat the ones that worked.
  let results: [token: string, result: PushResult][] = [];
  try {
    results = await sendPush(messages, expoToken);
  } catch (error) {
    if (!(error instanceof ExpoError && error.permanent)) throw error;
    // One bad token fails everyone's, such as one from another app. Halving finds it.
    if (messages.length > 1 && !error.badAccessToken) {
      const middle = messages[Math.ceil(messages.length / 2) - 1].to;
      await jobs.send({ type: 'notify', ...announcement, until: middle });
      await jobs.send({ type: 'notify', ...announcement, after: middle });
      return;
    }
    console.error(`[notifications] ${messages.length} weren’t sent:`, loggable(error));
  }
  if (phones.size > messages.length) {
    await jobs.send({ type: 'notify', ...announcement, after: messages.at(-1)!.to });
  }
  try {
    await handleErrors(db, results);
    const receipts = results.flatMap(([token, { id }]) => (id ? [[id, token]] : []));
    if (receipts.length === 0) return;
    await jobs.send(
      { type: 'check-receipts', receipts: Object.fromEntries(receipts) },
      { delaySeconds: RECEIPT_DELAY_SECONDS },
    );
  } catch (error) {
    // They've been sent, so trying the job again would send them twice.
    console.error('[notifications] Couldn’t follow up on what was sent:', loggable(error));
  }
}

/** Looks up what Google said about sent messages. `receipts` has each one's token by its id. */
export async function checkReceipts(
  { db, expoToken }: Tools,
  { receipts }: { receipts: Record<string, string> },
) {
  const answers = await getReceipts(Object.keys(receipts), expoToken);
  await handleErrors(
    db,
    Object.entries(answers).flatMap(([id, answer]) =>
      receipts[id] ? [[receipts[id], answer]] : [],
    ),
  );
}

/** Forgets phones that no longer have the app or allow notifications, and logs any other errors. */
async function handleErrors(db: Database, results: [token: string, result: PushResult][]) {
  const failed = results
    .filter(([, { status }]) => status === 'error')
    .map(([token, { details }]) => ({ token, error: details?.error ?? 'no code' }));
  const isGone = ({ error }: { error: string }) => error === 'DeviceNotRegistered';
  const others = failed.filter((failure) => !isGone(failure));
  if (others.length > 0) {
    // Only the codes: Expo's messages quote the token.
    const codes = [...new Set(others.map(({ error }) => error))].join(', ');
    console.error(`[notifications] ${others.length} weren’t delivered: ${codes}`);
  }
  const gone = failed.filter(isGone).map(({ token }) => token);
  if (gone.length > 0) await db.delete(pushTokens).where(inArray(pushTokens.token, gone));
}
