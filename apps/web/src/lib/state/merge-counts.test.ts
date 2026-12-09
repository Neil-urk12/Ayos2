// Merge, unmerge, remove and restore keep each group's reports right. Runs the real dashboard
// state against the Auth and Firestore emulators: from the repo root, `pnpm test:web`.
// One file on purpose: each test file would wipe the same emulator.
import { initializeApp as initAdmin } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminDb, Timestamp } from 'firebase-admin/firestore';
import { signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { terminate } from 'firebase/firestore';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { auth, db } from '#lib/firebase.ts';
import { staff } from './auth.svelte.ts';
import { duplicates } from './duplicates.svelte.ts';
import { queue } from './queue.svelte.ts';
import { reports } from './reports.svelte.ts';

vi.mock('#lib/firebase.ts', async () => {
	const { initializeApp } = await import('firebase/app');
	const { connectAuthEmulator, getAuth } = await import('firebase/auth');
	const { connectFirestoreEmulator, getFirestore } = await import('firebase/firestore');
	const app = initializeApp({ projectId: 'demo-ayos', apiKey: 'demo' });
	const auth = getAuth(app);
	connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, {
		disableWarnings: true
	});
	const db = getFirestore(app);
	const [host, port] = process.env.FIRESTORE_EMULATOR_HOST!.split(':');
	connectFirestoreEmulator(db, host, Number(port));
	return { app, auth, db };
});

const PROJECT_ID = 'demo-ayos';
const DAY_MS = 86_400_000;
const adminDb = () => getAdminDb();

function report(ageDays: number, extra: Record<string, unknown> = {}) {
	return {
		reporterId: 'resident',
		title: 'Deep pothole',
		category: 'road',
		street: 'Rizal St',
		area: 'Poblacion',
		reportCount: 1,
		status: 'received',
		reportedOn: 'Nov 1',
		receivedAt: 'Nov 1, 9:00 AM',
		danger: false,
		description: '',
		map: { x: 0.5, y: 0.5 },
		createdAt: Timestamp.fromMillis(Date.now() - ageDays * DAY_MS),
		...extra
	};
}

/** reportCount and mergedInto of every report, read past the dashboard's local copy. */
async function counts() {
	const snap = await adminDb().collection('reports').get();
	return Object.fromEntries(
		snap.docs.map((d) => [d.id, [d.get('reportCount'), d.get('mergedInto') ?? null]])
	);
}

let stopReports = () => {};

beforeAll(async () => {
	const fs = process.env.FIRESTORE_EMULATOR_HOST;
	const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
	if (!fs || !authHost)
		throw new Error('Run with the emulators: pnpm test:web from the repo root.');
	await fetch(`http://${fs}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, {
		method: 'DELETE'
	});
	await fetch(`http://${authHost}/emulator/v1/projects/${PROJECT_ID}/accounts`, {
		method: 'DELETE'
	});

	initAdmin({ projectId: PROJECT_ID });
	const user = await getAdminAuth().createUser({
		email: 'staff@test.local',
		password: 'secret123'
	});
	await getAdminAuth().setCustomUserClaims(user.uid, { staff: true });

	// A is the oldest group. B is a newer report at the same spot with C already merged into it,
	// so B's count (2) includes C's (1).
	const batch = adminDb().batch();
	batch.set(adminDb().doc('reports/A'), report(3));
	batch.set(adminDb().doc('reports/B'), report(2, { reportCount: 2 }));
	batch.set(adminDb().doc('reports/C'), report(1, { mergedInto: 'B' }));
	await batch.commit();

	staff.init();
	await signInWithEmailAndPassword(auth, 'staff@test.local', 'secret123');
	stopReports = reports.start();
	await vi.waitFor(
		() => {
			expect(staff.user).not.toBeNull();
			expect(reports.docs).toHaveLength(3);
		},
		{ timeout: 10_000 }
	);
});

afterAll(async () => {
	stopReports();
	await signOut(auth);
	await terminate(db);
});

describe('merge and unmerge counts', () => {
	it('merging moves the report and its children; unmerging takes back only its own count', async () => {
		expect(duplicates.current?.id).toBe('B->A');
		await duplicates.resolve('merged');
		expect(duplicates.lastActionMessage).toBe('Merged B into A.');
		expect(await counts()).toEqual({ A: [3, null], B: [1, 'A'], C: [1, 'A'] });

		await queue.unmergeReport('A', 'B');
		expect(queue.feedback).toBe('Unmerged B from A.');
		expect(await counts()).toEqual({ A: [2, null], B: [1, null], C: [1, 'A'] });
	});

	it('unmerging the same report twice subtracts its count once', async () => {
		// Two staff at once, then a stale tab.
		await Promise.all([queue.unmergeReport('A', 'C'), queue.unmergeReport('A', 'C')]);
		await queue.unmergeReport('A', 'C');
		expect(queue.feedback).toBe("Couldn't unmerge C: C is no longer merged into A.");
		expect(await counts()).toEqual({ A: [1, null], B: [1, null], C: [1, null] });
	});
});

// G, R and X: same pothole far from A, B and C, older than them so R->G is reviewed first.
describe('merging a group that changed meanwhile', () => {
	const far = { map: { x: 0.9, y: 0.9 } };

	beforeAll(async () => {
		const batch = adminDb().batch();
		batch.set(adminDb().doc('reports/G'), report(6, far));
		batch.set(adminDb().doc('reports/R'), report(5, far));
		batch.set(adminDb().doc('reports/X'), report(4, far));
		await batch.commit();
		await vi.waitFor(() => expect(reports.docs).toHaveLength(6), { timeout: 10_000 });
	});

	it('refuses while the local copy misses a report just merged into it', async () => {
		expect(duplicates.current?.id).toBe('R->G');
		// Another staff member merges X into R; this tab hasn't heard yet.
		stopReports();
		await adminDb().doc('reports/X').update({ mergedInto: 'R' });
		await adminDb().doc('reports/R').update({ reportCount: 2 });

		await duplicates.resolve('merged');
		expect(duplicates.lastActionMessage).toBe("Couldn't save: R just changed. Try again.");
		const stale = await counts();
		expect([stale.G, stale.R, stale.X]).toEqual([
			[1, null],
			[2, null],
			[1, 'R']
		]);

		// Once the tab catches up, the same merge takes X along.
		stopReports = reports.start();
		await vi.waitFor(() => expect(reports.byId('X')?.mergedInto).toBe('R'), { timeout: 10_000 });
		expect(duplicates.current?.id).toBe('R->G');
		await duplicates.resolve('merged');
		const merged = await counts();
		expect([merged.G, merged.R, merged.X]).toEqual([
			[3, null],
			[1, 'G'],
			[1, 'G']
		]);
	});
});

describe('remove and restore', () => {
	const members = ['G', 'R', 'X'];
	const waitForLocal = (status: string) =>
		vi.waitFor(
			() => {
				expect(reports.childrenOf('G')).toHaveLength(2);
				for (const id of members) expect(reports.byId(id)?.status).toBe(status);
			},
			{ timeout: 10_000 }
		);

	it('puts back the status, note and fix confirmation of a resolved group', async () => {
		await waitForLocal('received'); // R and X merged into G by the test above.
		queue.setDraft('G', 'Patched on Monday');
		await queue.sendUpdate('G');
		await queue.setStatus('G', 'Resolved');
		await waitForLocal('resolved');

		expect(await queue.removeIssue('G', 'Not a real pothole')).toBe(true);
		await waitForLocal('removed');
		expect(await queue.restoreIssue('G')).toBe(true);

		for (const id of members) {
			const data = (await adminDb().doc(`reports/${id}`).get()).data()!;
			expect([
				id,
				data.status,
				data.statusNote,
				data.awaitingConfirmation,
				data.preRemoval
			]).toEqual([id, 'resolved', 'Patched on Monday', true, undefined]);
		}
	});

	it('leaving Removed through the status menu puts back the note, not the removal reason', async () => {
		await waitForLocal('resolved'); // Restored by the test above, note 'Patched on Monday'.
		expect(await queue.removeIssue('G', 'Not a real pothole')).toBe(true);
		await waitForLocal('removed');
		await queue.setStatus('G', 'In progress');

		for (const id of members) {
			const data = (await adminDb().doc(`reports/${id}`).get()).data()!;
			expect([id, data.status, data.statusNote, data.preRemoval]).toEqual([
				id,
				'in_progress',
				'Patched on Monday',
				undefined
			]);
		}
	});
});
