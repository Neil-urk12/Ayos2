// Security rules tests for firebase/firestore.rules and firebase/storage.rules.
// Run from the repo root with `pnpm test:rules`, which starts the Firestore and Storage
// emulators, runs this file, and shuts them down again.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';

import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  arrayRemove,
  arrayUnion,
  collection,
  collectionGroup,
  deleteDoc,
  deleteField,
  doc,
  GeoPoint,
  getDoc,
  getDocs,
  increment,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { ref, uploadBytes } from 'firebase/storage';

const PROJECT_ID = 'demo-ayos';
const rulesFile = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

/** @type {import('@firebase/rules-unit-testing').RulesTestEnvironment} */
let env;

// Seeded reports. AY-ALICE1 belongs to alice; AY-GROUP1 is an older group by carol that
// AY-ALICE1 can be merged into; AY-FIXED1 is alice's report that staff marked resolved.
const ALICE_REPORT = 'AY-ALICE1';
const GROUP_REPORT = 'AY-GROUP1';
const FIXED_REPORT = 'AY-FIXED1';

function baseReport(reporterId, overrides = {}) {
  return {
    reporterId,
    title: 'Pothole',
    category: 'road',
    street: 'Rizal St',
    area: 'Poblacion',
    reportCount: 1,
    status: 'received',
    reportedOn: 'Nov 26',
    receivedAt: '9:00 AM',
    danger: false,
    description: 'Big pothole near the school',
    photoTone: 'warm',
    map: { x: 0.4, y: 0.6 },
    accuracy: 12,
    location: new GeoPoint(10.3325, 123.8955),
    geohash: 'wdqbx2w7k',
    createdAt: new Date('2026-11-20T09:00:00Z'),
    ...overrides,
  };
}

/** Fields a resident sends when filing a report (submitNew in reports-store.tsx). */
function newReportFields(reporterId) {
  const { createdAt: _ignored, ...rest } = baseReport(reporterId);
  return { ...rest, createdAt: serverTimestamp() };
}

// Auth contexts. sign_in_provider is what Firebase Auth puts in every ID token.
const guest = () =>
  env.authenticatedContext('guest', { firebase: { sign_in_provider: 'anonymous' } });
const resident = (uid) =>
  env.authenticatedContext(uid, {
    email: `${uid}@example.com`,
    email_verified: false,
    firebase: { sign_in_provider: 'password' },
  });
// Staff via the custom claim set by apps/web/scripts/set-staff.mjs.
const claimStaff = () =>
  env.authenticatedContext('staff-claim', {
    email: 'staff-claim@example.com',
    staff: true,
    firebase: { sign_in_provider: 'password' },
  });
// Staff via role: 'staff' on users/{uid}.
const roleStaff = () =>
  env.authenticatedContext('staff-role', {
    email: 'staff-role@example.com',
    firebase: { sign_in_provider: 'password' },
  });

/** Creates a report and its reporter's supporters doc in one batch, like createReport(). */
function fileReport(db, id, uid) {
  const batch = writeBatch(db);
  batch.set(doc(db, 'reports', id), newReportFields(uid));
  batch.set(doc(db, 'reports', id, 'supporters', uid), { uid, joinedAt: serverTimestamp() });
  return batch.commit();
}

/** Adds uid to a report, like joinReport(). */
function joinReport(db, id, uid) {
  const batch = writeBatch(db);
  batch.update(doc(db, 'reports', id), { reportCount: increment(1) });
  batch.set(doc(db, 'reports', id, 'supporters', uid), {
    uid,
    joinedAt: serverTimestamp(),
    similarHint: 'same',
  });
  return batch.commit();
}

/** Records uid's "still there" / "fixed" answer, like confirmIssue(). */
function confirmIssue(db, id, uid, value, field) {
  const counter = field ?? (value === 'fixed' ? 'confirmFixed' : 'confirmStillThere');
  const batch = writeBatch(db);
  batch.set(doc(db, 'reports', id, 'confirmations', uid), {
    uid,
    value,
    createdAt: serverTimestamp(),
  });
  batch.update(doc(db, 'reports', id), { [counter]: increment(1) });
  return batch.commit();
}

/** The merge transaction from apps/web/src/lib/state/duplicates.svelte.ts, trimmed down. */
function mergeReport(db, reportId, groupId, reviewerUid) {
  return runTransaction(db, async (tx) => {
    const fresh = (await tx.get(doc(db, 'reports', reportId))).data();
    const lead = (await tx.get(doc(db, 'reports', groupId))).data();
    tx.update(doc(db, 'reports', reportId), {
      mergedInto: groupId,
      mergeScore: '0.91',
      mergedBy: 'Test Staff',
      mergedAt: serverTimestamp(),
      status: lead.status,
      preMerge: { status: fresh.status, statusNote: null, verifiedAt: null, assignedTo: null },
    });
    tx.update(doc(db, 'reports', groupId), { reportCount: increment(fresh.reportCount) });
    tx.set(doc(db, 'duplicateSuggestions', `${reportId}_${groupId}`), {
      reportId,
      candidateGroupId: groupId,
      imageSimilarity: 0.9,
      distanceM: 10,
      timeGapDays: 1,
      combinedScore: 0.91,
      decision: 'confirmed',
      reviewedBy: reviewerUid,
      reviewedAt: serverTimestamp(),
    });
  });
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: rulesFile('firestore.rules') },
    storage: { rules: rulesFile('storage.rules') },
  });
});

after(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', 'staff-role'), {
      uid: 'staff-role',
      fullName: 'Role Staff',
      email: 'staff-role@example.com',
      lgu: 'Test LGU',
      role: 'staff',
    });
    await setDoc(doc(db, 'users', 'alice'), {
      uid: 'alice',
      fullName: 'Alice',
      email: 'alice@example.com',
      lgu: 'Test LGU',
      role: 'resident',
    });
    await setDoc(doc(db, 'reports', ALICE_REPORT), baseReport('alice'));
    await setDoc(doc(db, 'reports', ALICE_REPORT, 'supporters', 'alice'), { uid: 'alice' });
    await setDoc(doc(db, 'reports', GROUP_REPORT), baseReport('carol', { status: 'verified' }));
    await setDoc(doc(db, 'reports', GROUP_REPORT, 'supporters', 'carol'), { uid: 'carol' });
    await setDoc(
      doc(db, 'reports', FIXED_REPORT),
      baseReport('alice', { status: 'resolved', awaitingConfirmation: true, resolvedOn: 'Nov 25' }),
    );
    await setDoc(doc(db, 'reports', FIXED_REPORT, 'supporters', 'alice'), { uid: 'alice' });
    await setDoc(doc(db, 'tips', 'tip-1'), { title: 'Slow down near schools', body: '...' });
  });
});

describe('guests', () => {
  it('can browse the report list and map', async () => {
    await assertSucceeds(getDocs(collection(guest().firestore(), 'reports')));
  });

  it('can open a single report', async () => {
    await assertSucceeds(getDoc(doc(guest().firestore(), 'reports', ALICE_REPORT)));
  });

  it('can read safety tips', async () => {
    await assertSucceeds(getDocs(collection(guest().firestore(), 'tips')));
  });

  it('cannot create a report', async () => {
    await assertFails(fileReport(guest().firestore(), 'AY-GUEST1', 'guest'));
  });

  it('cannot create a report without the supporters doc either', async () => {
    await assertFails(
      setDoc(doc(guest().firestore(), 'reports', 'AY-GUEST2'), newReportFields('guest')),
    );
  });

  it('cannot join an existing report', async () => {
    await assertFails(joinReport(guest().firestore(), ALICE_REPORT, 'guest'));
  });

  it('cannot upload a report photo', async () => {
    const photo = ref(guest().storage(), 'users/guest/reports/AY-GUEST1/photo.jpg');
    await assertFails(uploadBytes(photo, new Uint8Array([1, 2, 3]), { contentType: 'image/jpeg' }));
  });

  it('signed-out visitors cannot read reports at all', async () => {
    await assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), 'reports')));
  });
});

describe('who joined a report', () => {
  const joinedBy = (db, uid) =>
    getDocs(query(collectionGroup(db, 'supporters'), where('uid', '==', uid)));

  it('residents can list the reports they joined', async () => {
    await assertSucceeds(joinedBy(resident('alice').firestore(), 'alice'));
  });

  it("guests and other residents cannot list someone else's", async () => {
    await assertFails(joinedBy(guest().firestore(), 'alice'));
    await assertFails(joinedBy(resident('bob').firestore(), 'alice'));
  });

  it('only staff can see who joined a report', async () => {
    await assertFails(
      getDocs(collection(guest().firestore(), 'reports', ALICE_REPORT, 'supporters')),
    );
    await assertSucceeds(
      getDocs(collection(claimStaff().firestore(), 'reports', ALICE_REPORT, 'supporters')),
    );
  });
});

describe('signed-up residents', () => {
  it('can create their own profile at sign-up, only as a resident', async () => {
    const db = resident('bob').firestore();
    const profile = {
      uid: 'bob',
      fullName: 'Bob',
      email: 'bob@example.com',
      lgu: 'Test LGU',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await assertFails(setDoc(doc(db, 'users', 'bob'), { ...profile, role: 'staff' }));
    await assertSucceeds(setDoc(doc(db, 'users', 'bob'), { ...profile, role: 'resident' }));
  });

  it('cannot promote themselves to staff', async () => {
    await assertFails(
      updateDoc(doc(resident('alice').firestore(), 'users', 'alice'), { role: 'staff' }),
    );
  });

  it("cannot read another user's profile", async () => {
    await assertFails(getDoc(doc(resident('bob').firestore(), 'users', 'alice')));
  });

  it('can create a report', async () => {
    await assertSucceeds(fileReport(resident('bob').firestore(), 'AY-BOB001', 'bob'));
  });

  it('cannot create a report in someone else’s name', async () => {
    const db = resident('bob').firestore();
    const batch = writeBatch(db);
    batch.set(doc(db, 'reports', 'AY-FAKE01'), newReportFields('alice'));
    batch.set(doc(db, 'reports', 'AY-FAKE01', 'supporters', 'bob'), {
      uid: 'bob',
      joinedAt: serverTimestamp(),
    });
    await assertFails(batch.commit());
  });

  it('can edit the description of their own report', async () => {
    await assertSucceeds(
      updateDoc(doc(resident('alice').firestore(), 'reports', ALICE_REPORT), {
        description: 'Now two potholes',
        danger: true,
      }),
    );
  });

  it("cannot edit another user's report", async () => {
    const db = resident('bob').firestore();
    const report = doc(db, 'reports', ALICE_REPORT);
    await assertFails(updateDoc(report, { description: 'Not a pothole' }));
    await assertFails(updateDoc(report, { danger: true }));
    await assertFails(updateDoc(report, { title: 'Changed' }));
    await assertFails(updateDoc(report, { reporterId: 'bob' }));
  });

  it("cannot delete another user's report", async () => {
    await assertFails(deleteDoc(doc(resident('bob').firestore(), 'reports', ALICE_REPORT)));
  });

  it('cannot delete their own report, even while it is still received', async () => {
    await assertFails(deleteDoc(doc(resident('alice').firestore(), 'reports', ALICE_REPORT)));
  });

  it('can join another user’s report once, adding exactly one', async () => {
    const db = resident('bob').firestore();
    await assertSucceeds(joinReport(db, ALICE_REPORT, 'bob'));
    await assertFails(joinReport(db, ALICE_REPORT, 'bob'));
  });

  it('cannot join a resolved report (a recurrence is filed as a new report)', async () => {
    await assertFails(joinReport(resident('bob').firestore(), FIXED_REPORT, 'bob'));
  });

  it('cannot inflate the report count', async () => {
    await assertFails(
      updateDoc(doc(resident('bob').firestore(), 'reports', ALICE_REPORT), {
        reportCount: increment(1),
      }),
    );
  });
});

describe('status changes', () => {
  for (const status of ['verified', 'in_progress', 'resolved']) {
    it(`a resident cannot set their own report to ${status}`, async () => {
      await assertFails(
        updateDoc(doc(resident('alice').firestore(), 'reports', ALICE_REPORT), { status }),
      );
    });
  }

  it("a resident cannot change another user's report status", async () => {
    await assertFails(
      updateDoc(doc(resident('bob').firestore(), 'reports', GROUP_REPORT), { status: 'resolved' }),
    );
  });

  it('a guest cannot change a status', async () => {
    await assertFails(
      updateDoc(doc(guest().firestore(), 'reports', ALICE_REPORT), { status: 'verified' }),
    );
  });

  it('a resident cannot write staff fields (note, assignment)', async () => {
    const report = doc(resident('alice').firestore(), 'reports', ALICE_REPORT);
    await assertFails(updateDoc(report, { statusNote: 'Fixed!' }));
    await assertFails(updateDoc(report, { assignedTo: 'alice' }));
  });

  it('staff with the custom claim can change a status', async () => {
    await assertSucceeds(
      updateDoc(doc(claimStaff().firestore(), 'reports', ALICE_REPORT), {
        status: 'verified',
        statusNote: 'Inspected on site',
      }),
    );
  });

  it('staff with role "staff" on their profile can change a status', async () => {
    await assertSucceeds(
      updateDoc(doc(roleStaff().firestore(), 'reports', ALICE_REPORT), { status: 'in_progress' }),
    );
  });

  it('a reporter can only reopen a resolved report with the fixed note', async () => {
    // The one resident status write the app makes: "Is it fixed?" → "No" (answerFix).
    const report = doc(resident('alice').firestore(), 'reports', FIXED_REPORT);
    await assertFails(
      updateDoc(report, {
        awaitingConfirmation: false,
        status: 'in_progress',
        statusNote: 'Staff did nothing',
        resolvedOn: deleteField(),
      }),
    );
    await assertFails(
      updateDoc(report, {
        awaitingConfirmation: false,
        status: 'received',
        resolvedOn: deleteField(),
      }),
    );
    await assertSucceeds(
      updateDoc(report, {
        awaitingConfirmation: false,
        status: 'in_progress',
        statusNote: 'Reopened after you said it is still broken',
        resolvedOn: deleteField(),
      }),
    );
  });

  it('a non-supporter cannot reopen a resolved report', async () => {
    await assertFails(
      updateDoc(doc(resident('bob').firestore(), 'reports', FIXED_REPORT), {
        awaitingConfirmation: false,
        status: 'in_progress',
        statusNote: 'Reopened after you said it is still broken',
        resolvedOn: deleteField(),
      }),
    );
  });
});

describe('merging duplicates', () => {
  it('a resident cannot merge reports', async () => {
    await assertFails(
      mergeReport(resident('alice').firestore(), ALICE_REPORT, GROUP_REPORT, 'alice'),
    );
  });

  it('a resident cannot set mergedInto on their own report', async () => {
    await assertFails(
      updateDoc(doc(resident('alice').firestore(), 'reports', ALICE_REPORT), {
        mergedInto: GROUP_REPORT,
      }),
    );
  });

  it('a resident cannot mark reports as duplicates of each other', async () => {
    const db = resident('alice').firestore();
    await assertFails(
      updateDoc(doc(db, 'reports', ALICE_REPORT), { notDuplicateOf: arrayUnion(GROUP_REPORT) }),
    );
    await assertFails(updateDoc(doc(db, 'reports', ALICE_REPORT), { recurrenceOf: GROUP_REPORT }));
  });

  it('a resident cannot record a duplicate decision', async () => {
    await assertFails(
      setDoc(doc(resident('alice').firestore(), 'duplicateSuggestions', 'x_y'), {
        decision: 'confirmed',
        reviewedBy: 'alice',
        reviewedAt: serverTimestamp(),
      }),
    );
  });

  it('a guest cannot merge reports', async () => {
    await assertFails(mergeReport(guest().firestore(), ALICE_REPORT, GROUP_REPORT, 'guest'));
  });

  it('staff can merge reports', async () => {
    await assertSucceeds(
      mergeReport(claimStaff().firestore(), ALICE_REPORT, GROUP_REPORT, 'staff-claim'),
    );
  });

  it('role-based staff can merge reports', async () => {
    await assertSucceeds(
      mergeReport(roleStaff().firestore(), ALICE_REPORT, GROUP_REPORT, 'staff-role'),
    );
  });
});

describe('storage', () => {
  it('is closed: photos live in Firestore, so not even your own folder takes uploads', async () => {
    const photo = ref(resident('bob').storage(), 'users/bob/reports/AY-BOB001/photo.jpg');
    await assertFails(uploadBytes(photo, new Uint8Array([1, 2, 3]), { contentType: 'image/jpeg' }));
  });
});

describe('report photos', () => {
  const prefix = 'data:image/jpeg;base64,';
  const dataUri = prefix + 'A'.repeat(1000);
  const remoteUrl = 'https://tracker.example/x.jpg';
  const photo = (uid) => ({ uid, data: dataUri, createdAt: serverTimestamp() });
  const photoRef = (db, reportId, id) => doc(db, 'reports', reportId, 'photos', id);

  it('a reporter can save photos on their own report', async () => {
    const db = resident('alice').firestore();
    await assertSucceeds(setDoc(photoRef(db, ALICE_REPORT, 'alice_0'), photo('alice')));
    await assertSucceeds(setDoc(photoRef(db, ALICE_REPORT, 'alice_2'), photo('alice')));
  });

  it('a reporter can set the thumbnail on their own report', async () => {
    await assertSucceeds(
      updateDoc(doc(resident('alice').firestore(), 'reports', ALICE_REPORT), {
        thumbnail: dataUri,
      }),
    );
  });

  it('nobody else can set the thumbnail', async () => {
    await assertFails(
      updateDoc(doc(resident('bob').firestore(), 'reports', ALICE_REPORT), { thumbnail: dataUri }),
    );
    await assertFails(
      updateDoc(doc(guest().firestore(), 'reports', ALICE_REPORT), { thumbnail: dataUri }),
    );
  });

  it('a thumbnail cannot be huge', async () => {
    await assertFails(
      updateDoc(doc(resident('alice').firestore(), 'reports', ALICE_REPORT), {
        thumbnail: prefix + 'A'.repeat(60001 - prefix.length),
      }),
    );
  });

  it('a thumbnail exactly at the limit is accepted', async () => {
    await assertSucceeds(
      updateDoc(doc(resident('alice').firestore(), 'reports', ALICE_REPORT), {
        thumbnail: prefix + 'A'.repeat(60000 - prefix.length),
      }),
    );
  });

  it('a thumbnail must be a JPEG data URI, not a URL', async () => {
    await assertFails(
      updateDoc(doc(resident('alice').firestore(), 'reports', ALICE_REPORT), {
        thumbnail: remoteUrl,
      }),
    );
  });

  it('at most 3 photos per person, under their own id', async () => {
    const db = resident('alice').firestore();
    await assertFails(setDoc(photoRef(db, ALICE_REPORT, 'alice_3'), photo('alice')));
    await assertFails(setDoc(photoRef(db, ALICE_REPORT, 'bob_0'), photo('alice')));
    await assertFails(setDoc(photoRef(db, ALICE_REPORT, 'alice_0'), photo('bob')));
  });

  it('a photo cannot be larger than the limit', async () => {
    await assertFails(
      setDoc(photoRef(resident('alice').firestore(), ALICE_REPORT, 'alice_0'), {
        ...photo('alice'),
        data: prefix + 'A'.repeat(900001 - prefix.length),
      }),
    );
  });

  it('a photo exactly at the limit is accepted', async () => {
    await assertSucceeds(
      setDoc(photoRef(resident('alice').firestore(), ALICE_REPORT, 'alice_0'), {
        ...photo('alice'),
        data: prefix + 'A'.repeat(900000 - prefix.length),
      }),
    );
  });

  it('a photo must be a JPEG data URI, not a URL', async () => {
    await assertFails(
      setDoc(photoRef(resident('alice').firestore(), ALICE_REPORT, 'alice_0'), {
        ...photo('alice'),
        data: remoteUrl,
      }),
    );
  });

  it('a resident who did not file or join the report cannot add photos', async () => {
    await assertFails(
      setDoc(photoRef(resident('bob').firestore(), ALICE_REPORT, 'bob_0'), photo('bob')),
    );
  });

  it('a joiner can add photos after joining', async () => {
    const db = resident('bob').firestore();
    await assertSucceeds(joinReport(db, ALICE_REPORT, 'bob'));
    await assertSucceeds(setDoc(photoRef(db, ALICE_REPORT, 'bob_0'), photo('bob')));
  });

  it('a guest cannot add photos', async () => {
    await assertFails(
      setDoc(photoRef(guest().firestore(), ALICE_REPORT, 'guest_0'), photo('guest')),
    );
  });

  it('photos cannot be edited, and only the owner or staff can delete them', async () => {
    await env.withSecurityRulesDisabled((ctx) =>
      setDoc(photoRef(ctx.firestore(), ALICE_REPORT, 'alice_0'), { uid: 'alice', data: dataUri }),
    );
    await assertFails(
      updateDoc(photoRef(resident('alice').firestore(), ALICE_REPORT, 'alice_0'), { data: 'x' }),
    );
    await assertFails(deleteDoc(photoRef(resident('bob').firestore(), ALICE_REPORT, 'alice_0')));
    await assertSucceeds(deleteDoc(photoRef(claimStaff().firestore(), ALICE_REPORT, 'alice_0')));
  });

  it('guests can view report photos', async () => {
    await assertSucceeds(
      getDocs(collection(guest().firestore(), 'reports', ALICE_REPORT, 'photos')),
    );
  });
});

describe('push notification tokens', () => {
  it('a user can add and remove their own phone token', async () => {
    const user = doc(resident('alice').firestore(), 'users', 'alice');
    await assertSucceeds(updateDoc(user, { fcmTokens: arrayUnion('token-1') }));
    await assertSucceeds(updateDoc(user, { fcmTokens: arrayRemove('token-1') }));
  });

  it("a user cannot add tokens to someone else's profile", async () => {
    await assertFails(
      updateDoc(doc(resident('bob').firestore(), 'users', 'alice'), {
        fcmTokens: arrayUnion('bob-phone'),
      }),
    );
  });

  it('tokens cannot be smuggled in with other fields', async () => {
    await assertFails(
      updateDoc(doc(resident('alice').firestore(), 'users', 'alice'), {
        fcmTokens: arrayUnion('token-1'),
        role: 'staff',
      }),
    );
  });
});

describe('similar-report hint (FR-10)', () => {
  function fileWithHint(db, id, hint) {
    const batch = writeBatch(db);
    batch.set(doc(db, 'reports', id), { ...newReportFields('bob'), similarHint: hint });
    batch.set(doc(db, 'reports', id, 'supporters', 'bob'), {
      uid: 'bob',
      joinedAt: serverTimestamp(),
    });
    return batch.commit();
  }

  it('a new report can say which similar report it is different from', async () => {
    await assertSucceeds(
      fileWithHint(resident('bob').firestore(), 'AY-BOBDIF', {
        reportId: ALICE_REPORT,
        choice: 'different',
      }),
    );
  });

  it('the hint must be well formed', async () => {
    const db = resident('bob').firestore();
    await assertFails(
      fileWithHint(db, 'AY-BOBBAD', { reportId: ALICE_REPORT, choice: 'merge-me' }),
    );
    await assertFails(fileWithHint(db, 'AY-BOBBA2', 'different'));
  });

  it("joining records 'looks the same' on the supporter doc, nothing else", async () => {
    const db = resident('bob').firestore();
    const batch = writeBatch(db);
    batch.update(doc(db, 'reports', ALICE_REPORT), { reportCount: increment(1) });
    batch.set(doc(db, 'reports', ALICE_REPORT, 'supporters', 'bob'), {
      uid: 'bob',
      joinedAt: serverTimestamp(),
      similarHint: 'different',
    });
    await assertFails(batch.commit());
  });
});

describe('still there / fixed confirmations (FR-11)', () => {
  it('a resident can answer once, and the count goes up by one', async () => {
    const db = resident('bob').firestore();
    await assertSucceeds(confirmIssue(db, GROUP_REPORT, 'bob', 'still_there'));
    let count;
    await env.withSecurityRulesDisabled(async (ctx) => {
      count = (await getDoc(doc(ctx.firestore(), 'reports', GROUP_REPORT))).data()
        .confirmStillThere;
    });
    assert.equal(count, 1);
    await assertFails(confirmIssue(db, GROUP_REPORT, 'bob', 'fixed'));
    await assertFails(confirmIssue(db, GROUP_REPORT, 'bob', 'still_there'));
  });

  it('the counter must match the answer', async () => {
    await assertFails(
      confirmIssue(resident('bob').firestore(), GROUP_REPORT, 'bob', 'fixed', 'confirmStillThere'),
    );
  });

  it('the count cannot be bumped without an answer, or by more than one', async () => {
    const db = resident('bob').firestore();
    await assertFails(updateDoc(doc(db, 'reports', GROUP_REPORT), { confirmFixed: increment(1) }));
    const batch = writeBatch(db);
    batch.set(doc(db, 'reports', GROUP_REPORT, 'confirmations', 'bob'), {
      uid: 'bob',
      value: 'fixed',
      createdAt: serverTimestamp(),
    });
    batch.update(doc(db, 'reports', GROUP_REPORT), { confirmFixed: increment(5) });
    await assertFails(batch.commit());
  });

  it('a resident cannot answer for someone else', async () => {
    await assertFails(confirmIssue(resident('bob').firestore(), GROUP_REPORT, 'carol', 'fixed'));
  });

  it('guests cannot answer', async () => {
    await assertFails(confirmIssue(guest().firestore(), GROUP_REPORT, 'guest', 'fixed'));
  });

  it('answers go on the group, not a report merged into it', async () => {
    await env.withSecurityRulesDisabled((ctx) =>
      updateDoc(doc(ctx.firestore(), 'reports', ALICE_REPORT), { mergedInto: GROUP_REPORT }),
    );
    await assertFails(confirmIssue(resident('bob').firestore(), ALICE_REPORT, 'bob', 'fixed'));
  });

  it('answers cannot be changed or deleted', async () => {
    const db = resident('bob').firestore();
    await assertSucceeds(confirmIssue(db, GROUP_REPORT, 'bob', 'fixed'));
    const answer = doc(db, 'reports', GROUP_REPORT, 'confirmations', 'bob');
    await assertFails(updateDoc(answer, { value: 'still_there' }));
    await assertFails(deleteDoc(answer));
  });

  it('only the resident and staff can read an answer, so nobody can list who answered', async () => {
    await assertSucceeds(confirmIssue(resident('bob').firestore(), GROUP_REPORT, 'bob', 'fixed'));
    const answers = (db) => collection(db, 'reports', GROUP_REPORT, 'confirmations');
    await assertSucceeds(getDoc(doc(answers(resident('bob').firestore()), 'bob')));
    await assertSucceeds(getDocs(answers(claimStaff().firestore())));
    await assertFails(getDocs(answers(guest().firestore())));
    await assertFails(getDocs(answers(resident('alice').firestore())));
    await assertFails(getDoc(doc(answers(resident('alice').firestore()), 'bob')));
  });
});

describe('settings', () => {
  it('residents and guests can read settings/priority (the duplicate radius), not change it', async () => {
    for (const db of [resident('alice').firestore(), guest().firestore()]) {
      await assertSucceeds(getDoc(doc(db, 'settings', 'priority')));
      await assertFails(setDoc(doc(db, 'settings', 'priority'), { duplicates: { radiusMeters: 500 } }));
    }
  });

  it('other settings docs stay staff-only', async () => {
    await assertFails(getDoc(doc(resident('alice').firestore(), 'settings', 'other')));
    await assertSucceeds(getDoc(doc(claimStaff().firestore(), 'settings', 'other')));
  });
});

describe('report location (FR-04)', () => {
  function fileWith(db, id, fields) {
    const batch = writeBatch(db);
    batch.set(doc(db, 'reports', id), { ...newReportFields('bob'), ...fields });
    batch.set(doc(db, 'reports', id, 'supporters', 'bob'), {
      uid: 'bob',
      joinedAt: serverTimestamp(),
    });
    return batch.commit();
  }

  it('a new report must have a GPS point and geohash', async () => {
    const db = resident('bob').firestore();
    const { location: _l, geohash: _g, ...withoutGps } = newReportFields('bob');
    const batch = writeBatch(db);
    batch.set(doc(db, 'reports', 'AY-NOGPS1'), withoutGps);
    batch.set(doc(db, 'reports', 'AY-NOGPS1', 'supporters', 'bob'), {
      uid: 'bob',
      joinedAt: serverTimestamp(),
    });
    await assertFails(batch.commit());
  });

  it('the location must be a GeoPoint and the geohash a short string', async () => {
    const db = resident('bob').firestore();
    await assertFails(fileWith(db, 'AY-BADGP1', { location: { lat: 10.3, lng: 123.9 } }));
    await assertFails(fileWith(db, 'AY-BADGP2', { geohash: 'wd' }));
    await assertSucceeds(fileWith(db, 'AY-GOODGP', {}));
  });

  it('the reporter cannot move the report afterwards', async () => {
    await assertFails(
      updateDoc(doc(resident('alice').firestore(), 'reports', ALICE_REPORT), {
        location: new GeoPoint(14.5995, 120.9842),
      }),
    );
  });
});
