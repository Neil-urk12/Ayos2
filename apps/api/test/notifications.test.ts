// Notifications (FR-12, FR-20): what each change tells people, who hears about it, and what happens
// when Expo or the queue lets us down. Includes the cases of functions/tests/test_logic.py.
import { inspect } from 'node:util';

import { eq } from 'drizzle-orm';
import { expect, onTestFinished, test, vi } from 'vitest';

import { pushTokens, reports, supporters, user } from '../src/db/schema.ts';
import { REOPEN_NOTE } from '../src/domain.ts';
import type { PushMessage, PushResult } from '../src/expo.ts';
import type { Job } from '../src/jobs.ts';
import { describeChange, type Change } from '../src/notifications.ts';
import { fakeAi, testApi } from './harness.ts';

const [LEAD, CHILD, OTHER] = ['AY-LEAD2345', 'AY-CHILD234', 'AY-THER2345'];
const RESOLVED = 'The LGU marked it fixed. Is it? Open the report to confirm.';
const COMBINED = 'LGU staff found the same problem reported by others. You’ll get its updates now.';

const phone = (name: string) => `ExponentPushToken[${name}]`;
const muteErrors = () => vi.spyOn(console, 'error').mockImplementation(() => {});

/** Expo's push service. Set `answer` to have it refuse a request, or `result` for one message. */
function fakeExpo() {
  const expo = {
    /** The messages in each request, as Expo got them, and what they were sent with. */
    requests: [] as PushMessage[][],
    headers: [] as Headers[],
    receiptsAsked: [] as string[][],
    receipts: {} as Record<string, PushResult>,
    answer: (_messages: PushMessage[]): Response | Promise<Response> | undefined => undefined,
    result: (message: PushMessage): PushResult => ({ status: 'ok', id: `receipt-${message.to}` }),
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    expo.headers.push(new Headers(init.headers));
    if (url === 'https://exp.host/--/api/v2/push/getReceipts') {
      expo.receiptsAsked.push(body.ids);
      return (await expo.answer([])) ?? Response.json({ data: expo.receipts });
    }
    if (url !== 'https://exp.host/--/api/v2/push/send') throw new Error(`Unexpected: ${url}`);
    expo.requests.push(body);
    return (await expo.answer(body)) ?? Response.json({ data: body.map(expo.result) });
  });
  onTestFinished(() => void vi.unstubAllGlobals());
  return expo;
}

const refusal = (status: number, code: string, message = '') =>
  Response.json({ errors: [{ code, message }] }, { status });

/**
 * Ana filed the lead and Ben the report merged into it; Cat joined the lead, and Dan is behind
 * neither. OTHER is Dan's. Everyone, staff included, has a phone.
 */
async function setup() {
  const api = await testApi();
  const people = {
    ana: await api.signUp('ana@example.com'),
    ben: await api.signUp('ben@example.com'),
    cat: await api.signUp('cat@example.com'),
    dan: await api.signUp('dan@example.com'),
    staff: await api.signUp('staff@example.com', 'staff'),
  };
  type Person = keyof typeof people;
  const ids = {} as Record<Person, string>;
  for (const { id, email } of await api.db.select().from(user)) {
    ids[email.split('@')[0] as Person] = id;
  }
  const names = Object.keys(people) as Person[];
  await api.db
    .insert(pushTokens)
    .values(names.map((name) => ({ token: phone(name), userId: ids[name] })));

  const add = async (id: string, by: Person, extra: Partial<typeof reports.$inferInsert> = {}) => {
    await api.db.insert(reports).values({
      id,
      reporterId: ids[by],
      title: 'Road damage on Rizal St',
      category: 'road',
      description: '',
      danger: false,
      street: 'Rizal St',
      area: 'Poblacion',
      latitude: 10.33,
      longitude: 123.89,
      accuracy: 5,
      createdAt: new Date('2026-12-01T08:00:00Z'),
      ...extra,
    });
    await join(id, by);
  };
  const join = (reportId: string, ...who: Person[]) =>
    api.db.insert(supporters).values(who.map((name) => ({ reportId, userId: ids[name] })));
  await add(LEAD, 'ana', { reportCount: 3 });
  await join(LEAD, 'cat');
  await add(CHILD, 'ben', {
    title: 'Pothole on Rizal St',
    mergedInto: LEAD,
    createdAt: new Date('2026-12-02T08:00:00Z'),
  });
  await add(OTHER, 'dan', { title: 'Drainage on Mabini St' });

  const expo = fakeExpo();
  const act = async (path: string, body?: unknown, as: Person = 'staff') => {
    const root = as === 'staff' ? '/api/staff/reports' : '/api/reports';
    const response = await api.call('POST', `${root}/${path}`, { cookie: people[as], body });
    expect(await response.json()).not.toHaveProperty('code');
    expect(response.status).toBe(200);
  };
  const tools = { db: api.db, files: api.bucket.files, ai: fakeAi(() => [1]) };
  const deliver = (job: Job, attempts = 1, expoToken?: string) =>
    api.queue.deliver(job, { ...tools, expoToken }, attempts);
  /** Runs the queued jobs, including the ones they queue, except for receipts. */
  const deliverAll = async () => {
    for (let job; (job = api.queue.sent.shift());) {
      if (job.type === 'notify') expect(await deliver(job)).toBe('done');
    }
  };
  /** Who was sent what since the last time this was called, and about which report. */
  const told = async () => {
    await deliverAll();
    const messages = expo.requests.splice(0).flat();
    const found = messages.map(({ to, title, body, data }) => [
      to.slice('ExponentPushToken['.length, -1),
      [data.reportId, title, body],
    ]);
    // Nobody twice.
    expect(new Set(found.map(([name]) => name)).size).toBe(found.length);
    return Object.fromEntries(found);
  };
  const change = (id: string, fields: Partial<typeof reports.$inferInsert>) =>
    api.db.update(reports).set(fields).where(eq(reports.id, id));
  const row = async (id: string) =>
    (await api.db.query.reports.findFirst({ where: eq(reports.id, id) }))!;
  const phones = async () => (await api.db.select().from(pushTokens)).map(({ token }) => token);
  /** Makes `count` more people, each with a phone, and has them join a report. */
  const crowd = async (count: number, reportId = LEAD) => {
    const crowdIds = Array.from({ length: count }, (_, i) => `p${String(i).padStart(4, '0')}`);
    await api.db
      .insert(user)
      .values(crowdIds.map((id) => ({ id, name: id, email: `${id}@x.ph`, lgu: 'Cebu' })));
    await api.db.insert(supporters).values(crowdIds.map((userId) => ({ reportId, userId })));
    await api.db
      .insert(pushTokens)
      .values(crowdIds.map((userId) => ({ token: phone(userId), userId })));
  };
  return { ...api, ids, people, act, told, deliver, expo, change, row, phones, add, join, crowd };
}

const plain = { status: 'verified', statusNote: null, mergedInto: null } as const;
const report = { id: LEAD, title: 'Pothole', ...plain };

test.each<[string, Partial<Change['before']>, Partial<Change['after']>, [string, string] | null]>([
  [
    'a new status',
    { status: 'received' },
    {},
    ['Pothole: Verified', 'Status changed to Verified.'],
  ],
  [
    'a new status with a note',
    {},
    { status: 'in_progress', statusNote: 'Crew on Monday' },
    ['Pothole: In progress', 'Crew on Monday'],
  ],
  [
    'resolved, whatever the note says',
    {},
    { status: 'resolved', statusNote: 'Filled in' },
    ['Pothole: Resolved', RESOLVED],
  ],
  [
    'removed, with the reason',
    {},
    { status: 'removed', statusNote: 'Private road' },
    ['Pothole: Removed', 'Private road'],
  ],
  [
    'back to received',
    {},
    { status: 'received' },
    ['Pothole: Received', 'Status changed to Received.'],
  ],
  [
    'a new note only',
    { statusNote: 'Old' },
    { statusNote: 'New' },
    ['Pothole: update from the LGU', 'New'],
  ],
  [
    'a merge, whatever else changed',
    { status: 'received' },
    { status: 'in_progress', statusNote: 'Crew on Monday', mergedInto: 'AY-G' },
    ['Pothole: combined with AY-G', COMBINED],
  ],
  [
    'a move to another group',
    { mergedInto: 'AY-F' },
    { mergedInto: 'AY-G' },
    ['Pothole: combined with AY-G', COMBINED],
  ],
  [
    'reopened by a resident',
    { status: 'resolved' },
    { status: 'in_progress', statusNote: REOPEN_NOTE },
    ['Pothole: In progress', 'Status changed to In progress.'],
  ],
  ['only the reopening note', {}, { statusNote: REOPEN_NOTE }, null],
  ['the same note again', { statusNote: 'Same' }, { statusNote: 'Same' }, null],
  ['a note taken away', { statusNote: 'Old' }, {}, null],
  ['a merge undone, with nothing else', { mergedInto: 'AY-G' }, {}, null],
  [
    'restored, without its old note',
    { status: 'removed', statusNote: 'Private road' },
    { status: 'in_progress', statusNote: 'Crew on Monday' },
    ['Pothole: In progress', 'Status changed to In progress.'],
  ],
  [
    'a merge undone, without its old note',
    { status: 'in_progress', statusNote: 'Crew on Monday', mergedInto: 'AY-G' },
    { statusNote: 'Thanks' },
    ['Pothole: Verified', 'Status changed to Verified.'],
  ],
  [
    'a merge undone, with only its old note back',
    { statusNote: 'Crew on Monday', mergedInto: 'AY-G' },
    { statusNote: 'Thanks' },
    null,
  ],
  ['nothing', {}, {}, null],
])('describes %s', (_, before, after, expected) => {
  const notice = describeChange({
    before: { ...plain, ...before },
    after: { ...report, ...after },
  });
  expect(notice && [notice.title, notice.body]).toEqual(expected);
});

test('long notes are cut to 500 characters, without cutting one in half', () => {
  const body = (statusNote: string) =>
    describeChange({ before: plain, after: { ...report, statusNote } })!.body;
  expect(body('🚧'.repeat(500))).toBe('🚧'.repeat(500));
  expect(body('🚧'.repeat(501))).toBe(`${'🚧'.repeat(499)}…`);
});

test('a status goes to everyone in the group, once each, about their own report', async () => {
  const { act, told, expo, deliver, queue, ids } = await setup();
  await act(`${LEAD}/status`, { status: 'in_progress' });
  expect(queue.sent).toHaveLength(1);
  const [job] = queue.sent;
  expect(job).toMatchObject({ type: 'notify', actorId: ids.staff });
  const body = 'Status changed to In progress.';
  expect(await told()).toEqual({
    ana: [LEAD, 'Road damage on Rizal St: In progress', body],
    ben: [CHILD, 'Pothole on Rizal St: In progress', body],
    cat: [LEAD, 'Road damage on Rizal St: In progress', body],
  });

  // Exactly what the app and Expo expect, and nothing else about the report or the person.
  await deliver(job);
  expect(expo.requests[0][0]).toEqual({
    to: phone('ana'),
    title: 'Road damage on Rizal St: In progress',
    body,
    data: { reportId: LEAD },
    channelId: 'status-updates',
    priority: 'high',
    tag: (job as { id: string }).id,
  });

  // The same status again is no news.
  await act(`${LEAD}/status`, { status: 'in_progress' });
  expect(queue.sent.filter(({ type }) => type === 'notify')).toEqual([]);
});

test('someone behind several reports in a group hears once, about the oldest', async () => {
  const { act, told, join } = await setup();
  await join(CHILD, 'ana', 'cat');
  await act(`${LEAD}/status`, { status: 'resolved' });
  const found = await told();
  expect(Object.keys(found).sort()).toEqual(['ana', 'ben', 'cat']);
  expect([found.ana[0], found.ben[0], found.cat[0]]).toEqual([LEAD, CHILD, LEAD]);
});

test('all of someone’s phones are told', async () => {
  const { act, told, db, ids } = await setup();
  await db.insert(pushTokens).values({ token: phone('ana-tablet'), userId: ids.ana });
  await act(`${LEAD}/note`, { note: 'Crew on Monday' });
  expect(Object.keys(await told()).sort()).toEqual(['ana', 'ana-tablet', 'ben', 'cat']);
});

test('updates, removals and restoring reach the people who reported it', async () => {
  const { act, told, change } = await setup();
  await change(CHILD, { statusNote: 'Thanks' });
  await act(`${LEAD}/note`, { note: 'Crew on Monday' });
  const update = 'update from the LGU';
  expect(await told()).toMatchObject({
    ana: [LEAD, `Road damage on Rizal St: ${update}`, 'Crew on Monday'],
    ben: [CHILD, `Pothole on Rizal St: ${update}`, 'Crew on Monday'],
  });
  await act(`${LEAD}/note`, { note: 'Crew on Monday' });
  expect(await told()).toEqual({});

  await act(`${LEAD}/remove`, { reason: 'Private road' });
  expect(await told()).toMatchObject({
    ana: [LEAD, 'Road damage on Rizal St: Removed', 'Private road'],
    ben: [CHILD, 'Pothole on Rizal St: Removed', 'Private road'],
  });
  await act(`${LEAD}/remove`, { reason: 'Really private' });
  expect(await told()).toEqual({});

  await act(`${LEAD}/restore`);
  expect(await told()).toMatchObject({
    ana: [LEAD, 'Road damage on Rizal St: Received', 'Status changed to Received.'],
    ben: [CHILD, 'Pothole on Rizal St: Received', 'Status changed to Received.'],
  });

  // Picking a status restores it too.
  await act(`${LEAD}/remove`, { reason: 'Private road' });
  await told();
  await act(`${LEAD}/status`, { status: 'verified', removed: true });
  expect(await told()).toMatchObject({
    ana: [LEAD, 'Road damage on Rizal St: Verified', 'Status changed to Verified.'],
  });
});

test('changes that only staff see tell nobody', async () => {
  const { act, queue, change } = await setup();
  await change(LEAD, { confirmFixed: 2, analysisStatus: 'failed' });
  await act(`${LEAD}/severity`, { severity: 4 });
  await act(`${LEAD}/keep-open`, { seen: 2 });
  await act(`${LEAD}/photos-checked`);
  const decide = (decision: string, id: string, groupId: string) =>
    act(`${id}/duplicate-decision`, { groupId, decision, combinedScore: 0.8 });
  await decide('recurrence', OTHER, LEAD);
  await decide('rejected', LEAD, OTHER);
  expect(queue.sent).toEqual([]);
});

test('a refused change tells nobody', async () => {
  const { call, people, queue, change } = await setup();
  const post = async (path: string, body: unknown, cookie = people.staff) =>
    (await call('POST', path, { body, cookie })).status;
  expect(await post(`/api/staff/reports/${CHILD}/note`, { note: 'Hi' })).toBe(409);
  expect(await post(`/api/staff/reports/${LEAD}/note`, { note: 'Hi' }, people.dan)).toBe(403);
  await change(LEAD, { status: 'resolved', awaitingConfirmation: true });
  expect(await post(`/api/reports/${LEAD}/answer-fix`, { fixed: false }, people.dan)).toBe(403);
  expect(queue.sent).toEqual([]);
});

test('a merge tells the people whose report moved, not the group’s', async () => {
  const { act, told, change } = await setup();
  await change(OTHER, { status: 'in_progress', statusNote: 'Crew on Monday' });
  await act(`${LEAD}/duplicate-decision`, {
    groupId: OTHER,
    decision: 'confirmed',
    combinedScore: 0.8,
  });
  expect(await told()).toEqual({
    ana: [LEAD, `Road damage on Rizal St: combined with ${OTHER}`, COMBINED],
    ben: [CHILD, `Pothole on Rizal St: combined with ${OTHER}`, COMBINED],
    cat: [LEAD, `Road damage on Rizal St: combined with ${OTHER}`, COMBINED],
  });
});

test('an unmerge only tells people if their report’s status goes back', async () => {
  const { act, told, change } = await setup();
  const preMerge = {
    status: 'received',
    statusNote: 'Thanks',
    verifiedAt: null,
    assignedTo: null,
  } as const;
  await change(CHILD, { preMerge, statusNote: 'Crew on Monday' });
  await act(`${LEAD}/unmerge`, { reportId: CHILD });
  expect(await told()).toEqual({});

  await change(CHILD, { mergedInto: LEAD, preMerge, status: 'in_progress' });
  await act(`${LEAD}/unmerge`, { reportId: CHILD });
  expect(await told()).toEqual({
    ben: [CHILD, 'Pothole on Rizal St: Received', 'Status changed to Received.'],
  });
});

test('reopening tells the others on that report, and accepting a fix tells nobody', async () => {
  const { act, told, change } = await setup();
  const fixed = {
    status: 'resolved',
    statusNote: 'Filled in',
    awaitingConfirmation: true,
  } as const;
  await change(LEAD, fixed);
  await act(`${LEAD}/answer-fix`, { fixed: true }, 'cat');
  expect(await told()).toEqual({});
  await change(LEAD, fixed);
  await act(`${LEAD}/answer-fix`, { fixed: false }, 'cat');
  expect(await told()).toEqual({
    ana: [LEAD, 'Road damage on Rizal St: In progress', 'Status changed to In progress.'],
  });
});

test('staff aren’t told about their own change to a report they’re behind', async () => {
  const { act, told, join, queue } = await setup();
  await join(LEAD, 'staff');
  await act(`${LEAD}/status`, { status: 'verified' });
  expect(Object.keys(await told()).sort()).toEqual(['ana', 'ben', 'cat']);
  expect(queue.sent).toEqual([]);
});

test('nothing is sent if nobody has a phone', async () => {
  const { act, told, db, expo } = await setup();
  await db.delete(pushTokens);
  await act(`${LEAD}/status`, { status: 'verified' });
  expect(await told()).toEqual({});
  expect(expo.headers).toEqual([]);
});

test('a change is saved even if the queue is down', async () => {
  const { act, queue, row, change } = await setup();
  const errors = muteErrors();
  queue.failing = true;
  await act(`${LEAD}/note`, { note: 'Secret note' });
  await act(`${OTHER}/duplicate-decision`, {
    groupId: LEAD,
    decision: 'confirmed',
    combinedScore: 0.8,
  });
  await act(`${LEAD}/unmerge`, { reportId: CHILD });
  await change(LEAD, { status: 'resolved', awaitingConfirmation: true });
  await act(`${LEAD}/answer-fix`, { fixed: false }, 'ana');
  expect(await row(LEAD)).toMatchObject({ status: 'in_progress' });
  expect(await row(OTHER)).toMatchObject({ mergedInto: LEAD });
  expect(await row(CHILD)).toMatchObject({ mergedInto: null });
  expect(errors.mock.calls[0][0]).toBe(`[notifications] Nobody was told about ${LEAD}, ${CHILD}:`);
  expect(inspect(errors.mock.calls, { depth: 9 })).not.toContain('Secret note');
});

test('a status or merge that has changed again isn’t announced any more; an update still is', async () => {
  const { act, queue, deliver, expo } = await setup();
  await act(`${LEAD}/note`, { note: 'Crew on Monday' });
  await act(`${LEAD}/status`, { status: 'resolved' });
  await act(`${LEAD}/status`, { status: 'in_progress' });
  await act(`${OTHER}/duplicate-decision`, {
    groupId: LEAD,
    decision: 'confirmed',
    combinedScore: 0.8,
  });
  await act(`${LEAD}/unmerge`, { reportId: OTHER });
  const jobs = [...queue.sent];
  const titles: string[][] = [];
  // Out of order, as when Expo was down for the first ones.
  for (const job of jobs.toReversed()) {
    expect(await deliver(job, 3)).toBe('done');
    titles.push(expo.requests.splice(0).flatMap((sent) => sent.map(({ title }) => title)));
  }
  const [unmerged, merged, reopened, resolved, note] = titles;
  expect(unmerged).toEqual(['Drainage on Mabini St: Received']);
  expect(merged).toEqual([]);
  expect(reopened).toHaveLength(3);
  expect(resolved).toEqual([]);
  expect(note).toEqual([
    'Road damage on Rizal St: update from the LGU',
    'Pothole on Rizal St: update from the LGU',
    'Road damage on Rizal St: update from the LGU',
  ]);
});

test('large groups are sent 100 phones at a time, one request per job', async () => {
  const { act, queue, deliver, expo, crowd } = await setup();
  await crowd(230);
  await act(`${LEAD}/status`, { status: 'verified' });
  const tags = new Set<string>();
  for (const size of [100, 100, 33]) {
    const [job, ...rest] = queue.sent.splice(0).filter(({ type }) => type === 'notify');
    expect(rest).toEqual([]);
    expect(await deliver(job)).toBe('done');
    expect(expo.requests.at(-1)).toHaveLength(size);
    expo.requests.at(-1)!.forEach(({ tag }) => tags.add(tag));
  }
  expect(queue.sent.map(({ type }) => type)).toEqual(['check-receipts']);
  expect(new Set(expo.requests.flat().map(({ to }) => to)).size).toBe(233);
  expect(tags.size).toBe(1);
});

test('when a later part fails, only that part is sent again', async () => {
  const { act, queue, deliver, expo, crowd } = await setup();
  muteErrors();
  await crowd(150);
  await act(`${LEAD}/status`, { status: 'verified' });
  await deliver(queue.sent.shift()!);
  const next = queue.sent.find(({ type }) => type === 'notify')!;
  expo.answer = () => refusal(503, 'UNAVAILABLE');
  expect(await deliver(next)).toBe('retry');
  expo.answer = () => undefined;
  expect(await deliver(next, 2)).toBe('done');
  const [first, , again] = expo.requests.map((messages) => messages.map(({ to }) => to));
  expect(first).toHaveLength(100);
  expect(again).toHaveLength(53);
  expect(first.filter((to) => again.includes(to))).toEqual([]);
});

test('if the next part can’t be queued, the job is tried again', async () => {
  const { act, queue, deliver, crowd } = await setup();
  muteErrors();
  await crowd(150);
  await act(`${LEAD}/status`, { status: 'verified' });
  const [job] = queue.sent;
  queue.failing = true;
  expect(await deliver(job)).toBe('retry');
});

test.each<[string, () => Response | Promise<Response>]>([
  ['answers 429', () => refusal(429, 'TOO_MANY_REQUESTS')],
  ['is down', () => new Response('<h1>Bad gateway</h1>', { status: 502 })],
  ['can’t be reached', () => Promise.reject(new TypeError('fetch failed'))],
  ['answers with something else', () => new Response('<h1>Hello</h1>')],
  ['answers without results', () => Response.json({})],
])('tries again later when Expo %s', async (_, answer) => {
  const { act, queue, deliver, expo } = await setup();
  muteErrors();
  await act(`${LEAD}/status`, { status: 'verified' });
  const [job] = queue.sent;
  expo.answer = answer;
  expect(await deliver(job)).toBe('retry');
  expect(expo.requests).toHaveLength(1);
  expect(queue.sent).toEqual([job]);
  expo.answer = () => undefined;
  expect(await deliver(job, 2)).toBe('done');
});

test('gives up on a request after 10 seconds', async () => {
  const { act, queue, deliver, expo } = await setup();
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  await act(`${LEAD}/status`, { status: 'verified' });
  await deliver(queue.sent[0]);
  expect(timeout).toHaveBeenCalledWith(10_000);
  timeout.mockRestore();
  expect(expo.requests).toHaveLength(1);
});

// Expo's docs don't say which status it answers for tokens from different apps.
test.each([400, 422])(
  'one token that Expo refuses with %i doesn’t stop everyone else’s, or repeat them',
  async (status) => {
    const { act, queue, deliver, expo, crowd } = await setup();
    const errors = muteErrors();
    await crowd(130);
    await act(`${LEAD}/status`, { status: 'verified' });
    const bad = phone('p0042');
    const delivered: string[] = [];
    expo.answer = (messages) => {
      if (messages.some(({ to }) => to === bad))
        return refusal(status, 'VALIDATION_ERROR', `Bad: ${bad}`);
      // Expo is down for a moment, after the first part was sent.
      if (delivered.length > 0 && errors.mock.calls.length === 0)
        return refusal(503, 'UNAVAILABLE');
      delivered.push(...messages.map(({ to }) => to));
      return undefined;
    };
    const followedUp: string[] = [];
    for (let job; (job = queue.sent.shift());) {
      if (job.type === 'check-receipts') {
        followedUp.push(...Object.values(job.receipts));
        continue;
      }
      const outcome: string = await deliver(job);
      if (outcome === 'retry') queue.sent.push(job);
    }
    expect(delivered).toHaveLength(132);
    expect(new Set(delivered).size).toBe(132);
    expect(followedUp.sort()).toEqual(delivered.sort());
    expect(errors.mock.calls.map(([text]) => text)).toEqual([
      '[jobs] notify failed:',
      '[notifications] 1 weren’t sent:',
    ]);
    const logged = inspect(errors.mock.calls, { depth: 9 });
    expect(logged).toContain(`Expo answered ${status} (VALIDATION_ERROR)`);
    expect(logged).not.toContain('PushToken');
  },
);

test.each([401, 403])('an access token refused with %i isn’t tried again', async (status) => {
  const { act, queue, deliver, expo } = await setup();
  const errors = muteErrors();
  await act(`${LEAD}/status`, { status: 'verified' });
  const [job] = queue.sent;
  expo.answer = () => refusal(status, 'UNAUTHORIZED');
  expect(await deliver(job)).toBe('done');
  expect(expo.requests).toHaveLength(1);
  expect(queue.sent).toEqual([job]);
  expect(inspect(errors.mock.calls, { depth: 9 })).toContain('UNAUTHORIZED');
});

test('the access token is only sent if there is one', async () => {
  const { act, queue, deliver, expo } = await setup();
  await act(`${LEAD}/status`, { status: 'verified' });
  // Empty in .env.
  await deliver(queue.sent[0], 1, '');
  await deliver(queue.sent[0], 1, 'expo-secret');
  expect(expo.headers.map((headers) => headers.get('authorization'))).toEqual([
    null,
    'Bearer expo-secret',
  ]);
});

test('phones Expo or Google no longer know are forgotten; other errors are logged', async () => {
  const { act, queue, deliver, expo, phones } = await setup();
  const errors = muteErrors();
  const failure = (error: string, to: string): PushResult => ({
    status: 'error',
    message: `"${to}" is not a registered push notification recipient`,
    details: { error },
  });
  expo.result = ({ to }) =>
    to === phone('ana') ? failure('DeviceNotRegistered', to) : { status: 'ok', id: `r-${to}` };
  await act(`${LEAD}/status`, { status: 'verified' });
  expect(await deliver(queue.sent.shift()!)).toBe('done');
  expect(await phones()).not.toContain(phone('ana'));
  expect(await phones()).toHaveLength(4);

  // Google's answer comes later.
  expect(queue.delays.at(-1)).toBe(15 * 60);
  const [job] = queue.sent;
  expect(job).toEqual({
    type: 'check-receipts',
    receipts: { [`r-${phone('ben')}`]: phone('ben'), [`r-${phone('cat')}`]: phone('cat') },
  });
  expo.receipts = {
    [`r-${phone('ben')}`]: failure('DeviceNotRegistered', phone('ben')),
    [`r-${phone('cat')}`]: failure('InvalidCredentials', phone('cat')),
  };
  expect(errors).not.toHaveBeenCalled();
  expect(await deliver(job)).toBe('done');
  expect(expo.receiptsAsked).toEqual([[`r-${phone('ben')}`, `r-${phone('cat')}`]]);
  expect((await phones()).sort()).toEqual(['cat', 'dan', 'staff'].map(phone));
  expect(errors.mock.calls).toEqual([['[notifications] 1 weren’t delivered: InvalidCredentials']]);
});

test('receipts that can’t be fetched are tried again, and missing ones are left', async () => {
  const { deliver, expo, phones } = await setup();
  const errors = muteErrors();
  const job: Job = { type: 'check-receipts', receipts: { r1: phone('ana') } };
  expo.answer = () => refusal(500, 'INTERNAL');
  expect(await deliver(job)).toBe('retry');
  expect(errors.mock.calls[0][0]).toBe('[jobs] check-receipts failed:');
  expo.answer = () => undefined;
  expect(await deliver(job)).toBe('done');
  expect(await phones()).toHaveLength(5);
});

test('trouble after sending doesn’t send it again', async () => {
  const { act, queue, deliver, db, expo } = await setup();
  const errors = muteErrors();
  await act(`${LEAD}/status`, { status: 'verified' });
  const [job] = queue.sent;
  // Fewer results than messages, so there's no telling whose they are.
  expo.answer = () => Response.json({ data: [] });
  expect(await deliver(job)).toBe('done');
  expect(errors.mock.calls.splice(0)[0][0]).toContain('Couldn’t follow up');
  expo.answer = () => undefined;
  queue.failing = true;
  expect(await deliver(job)).toBe('done');
  expect(errors.mock.calls[0][0]).toContain('Couldn’t follow up');
  // If the database is down before that, nothing was sent yet.
  const { select } = db;
  db.select = () => {
    throw new Error('The database is down');
  };
  expect(await deliver(job)).toBe('retry');
  db.select = select;
});
