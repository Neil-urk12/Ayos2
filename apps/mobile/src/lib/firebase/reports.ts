import { FirebaseError } from 'firebase/app';
import {
  collection,
  collectionGroup,
  deleteField,
  doc,
  documentId,
  GeoPoint,
  getDocFromServer,
  increment,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type QuerySnapshot,
  type Unsubscribe,
} from 'firebase/firestore';

import { collections, db } from './firestore';

/** Must match the reopen branch in firebase/firestore.rules exactly, or the write is denied. */
export const REOPEN_NOTE = 'Reopened after you said it is still broken';

/** Fields a resident writes when filing a report. Must match validNewReport in firestore.rules. */
export type NewReportFields = {
  title: string;
  category: string;
  street: string;
  area: string;
  reportedOn: string;
  receivedAt: string;
  danger: boolean;
  description: string;
  photoTone: string;
  map: { x: number; y: number };
  accuracy: number;
  /** GPS position and its geohash, for nearby queries (FR-04). */
  location: GeoPoint;
  geohash: string;
  /** Set when the resident saw a similar report and said it's a different problem (FR-10). */
  similarHint?: { reportId: string; choice: 'different' };
};

/** A resident's answer to "Is it still there?" (FR-11). */
export type Confirmation = 'still_there' | 'fixed';

/** The counter on the report that each answer adds to. Must match firestore.rules. */
export const confirmationCountField: Record<Confirmation, 'confirmStillThere' | 'confirmFixed'> = {
  still_there: 'confirmStillThere',
  fixed: 'confirmFixed',
};

export type ReportSnapshot = { id: string; data: DocumentData };

const reportRef = (id: string) => doc(db, collections.reports, id);
const supporterRef = (reportId: string, uid: string) =>
  doc(db, collections.reports, reportId, collections.supporters, uid);
const confirmationRef = (reportId: string, uid: string) =>
  doc(db, collections.reports, reportId, collections.confirmations, uid);

const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Short, readable report ids like "AY-7KQ2MXP4", used as the Firestore document id. */
export function newReportId() {
  let suffix = '';
  // 8 characters: with 6, two of the first 10,000 reports share an id about 5% of the time.
  for (let i = 0; i < 8; i++) {
    suffix += ID_ALPHABET[Math.floor(Math.random() * ID_ALPHABET.length)];
  }
  return `AY-${suffix}`;
}

const toSnapshots = (snap: QuerySnapshot): ReportSnapshot[] =>
  snap.docs.map((d) => ({ id: d.id, data: d.data({ serverTimestamps: 'estimate' }) }));

// shortcut: every open report in the city loads on launch (thumbnails up to 60 KB each), since
// the cache is in memory only; add geohashQueryBounds around the user if open reports near ~1,000.
/** Calls back with every unresolved report, including pending local writes. */
export function watchOpenReports(
  onChange: (reports: ReportSnapshot[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    query(
      collection(db, collections.reports),
      where('status', 'in', ['received', 'verified', 'in_progress']),
    ),
    (snap) => onChange(toSnapshots(snap)),
    onError,
  );
}

/** Calls back with these reports (the user's own, resolved ones included) as one list. */
export function watchReportsById(
  ids: string[],
  onChange: (reports: ReportSnapshot[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  // An `in` filter takes at most 30 values, so listen in chunks and report them together.
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30));
  const results: ReportSnapshot[][] = chunks.map(() => []);
  const unsubscribes = chunks.map((chunk, i) =>
    onSnapshot(
      query(collection(db, collections.reports), where(documentId(), 'in', chunk)),
      (snap) => {
        results[i] = toSnapshots(snap);
        onChange(results.flat());
      },
      onError,
    ),
  );
  return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
}

/** Calls back with the ids of every report the user filed or joined. */
export function watchJoinedReportIds(
  uid: string,
  onChange: (ids: Set<string>) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    query(collectionGroup(db, collections.supporters), where('uid', '==', uid)),
    (snap) => onChange(new Set(snap.docs.map((d) => d.ref.parent.parent?.id ?? ''))),
    onError,
  );
}

/** Creates the report and the reporter's supporters/{uid} doc in one batch, as the rules require. */
export function createReport(id: string, uid: string, fields: NewReportFields) {
  const batch = writeBatch(db);
  batch.set(reportRef(id), {
    ...fields,
    reporterId: uid,
    reportCount: 1,
    status: 'received',
    createdAt: serverTimestamp(),
  });
  batch.set(supporterRef(id, uid), { uid, joinedAt: serverTimestamp() });
  return batch.commit();
}

/**
 * Adds the user to an existing report: reportCount + 1 alongside their supporters/{uid} doc.
 * similarHint 'same' records that they said it "looks the same" on the duplicate check (FR-10).
 */
export function joinReport(id: string, uid: string) {
  const batch = writeBatch(db);
  batch.update(reportRef(id), { reportCount: increment(1) });
  batch.set(supporterRef(id, uid), { uid, joinedAt: serverTimestamp(), similarHint: 'same' });
  return batch.commit();
}

/**
 * Records the user's one answer for an issue group (its lead report) and adds it to the count,
 * in one batch as the rules require. A second answer from the same user is refused.
 */
export function confirmIssue(groupId: string, uid: string, value: Confirmation) {
  const batch = writeBatch(db);
  batch.set(confirmationRef(groupId, uid), { uid, value, createdAt: serverTimestamp() });
  batch.update(reportRef(groupId), { [confirmationCountField[value]]: increment(1) });
  return batch.commit();
}

/** Used until settings/priority loads, or when it has no valid radius. */
export const DEFAULT_SIMILAR_RADIUS_METRES = 30;

/**
 * Calls back with the duplicate radius staff set on the dashboard (settings/priority
 * duplicates.radiusMeters), so "already reported?" matches what staff are shown (FR-10).
 */
export function watchSimilarRadius(onChange: (metres: number) => void): Unsubscribe {
  return onSnapshot(
    doc(db, collections.settings, 'priority'),
    (snap) => {
      const metres = snap.data()?.duplicates?.radiusMeters;
      onChange(
        typeof metres === 'number' && Number.isFinite(metres) && metres > 0
          ? metres
          : DEFAULT_SIMILAR_RADIUS_METRES,
      );
    },
    () => onChange(DEFAULT_SIMILAR_RADIUS_METRES),
  );
}

/** Calls back with the user's answer for an issue group, or null if they haven't answered. */
export function watchConfirmation(
  groupId: string,
  uid: string,
  onChange: (value: Confirmation | null) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    confirmationRef(groupId, uid),
    (snap) => onChange(snap.exists() ? (snap.data().value as Confirmation) : null),
    onError,
  );
}

/** The report this one was merged into, if any, read from the server (not the local copy). */
export async function mergedIntoOnServer(id: string): Promise<string | undefined> {
  const snap = await getDocFromServer(reportRef(id));
  return snap.data()?.mergedInto;
}

/** Answers "LGU marked this fixed. Is it?" for a resolved report. */
export function answerFix(id: string, fixed: boolean) {
  return updateDoc(
    reportRef(id),
    fixed
      ? { awaitingConfirmation: false }
      : {
          awaitingConfirmation: false,
          status: 'in_progress',
          statusNote: REOPEN_NOTE,
          // The rules reject null/undefined here; the field has to be removed.
          resolvedOn: deleteField(),
        },
  );
}

const messages: Record<string, string> = {
  'permission-denied': 'You don’t have permission to do that. Guests can’t send or join reports.',
  unavailable: 'No internet connection. Check your connection and try again.',
  'deadline-exceeded': 'The request timed out. Check your connection and try again.',
  'not-found': 'That report no longer exists.',
};

/** Turns a Firestore error from a report write into a sentence to show the user. */
export function reportErrorMessage(error: unknown): string {
  if (error instanceof FirebaseError && messages[error.code]) {
    return messages[error.code];
  }
  return 'Something went wrong. Please try again.';
}
