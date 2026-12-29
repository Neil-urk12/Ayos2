// Who may add, see and delete report photos, carried over from "report photos" in
// firebase/tests/rules.test.mjs, and what happens to the files when something fails.
import { eq } from 'drizzle-orm';
import { describe, expect, test, vi } from 'vitest';

import { embeddings, imageScores, photos, reports, user } from '../src/db/schema.ts';
import { isJpeg, MAX_PHOTO_BYTES, MAX_THUMBNAIL_BYTES } from '../src/photos.ts';
import { API, fakeAi, jpeg, testApi } from './harness.ts';

const ID = 'AY-ALYCE234';

/** Alice's report, with Bob, a staff member and a guest around it. */
async function setup() {
  const api = await testApi();
  const people = {
    alice: await api.signUp('alice@example.com'),
    bob: await api.signUp('bob@example.com'),
    staff: await api.signUp('staff@example.com', 'staff'),
    guest: undefined,
  };
  type Person = keyof typeof people;
  const as = async (person: Person, method: string, path: string, body?: unknown) => {
    const response = await api.call(method, `/api${path}`, { cookie: people[person], body });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
  };
  const filed = await as('alice', 'POST', '/reports', {
    id: ID,
    category: 'road',
    description: '',
    danger: false,
    street: 'Rizal St',
    area: 'Poblacion',
    latitude: 10.33,
    longitude: 123.89,
    accuracy: 5,
  });
  expect(filed.status).toBe(201);
  const upload = (person: Person, position: number | string, file: unknown = jpeg()) =>
    as(person, 'PUT', `/reports/${ID}/photos/${position}`, file);
  const row = async () => (await api.db.query.reports.findFirst({ where: eq(reports.id, ID) }))!;
  return { ...api, as, upload, row, people };
}

/** Quiet, and returns what was logged. */
const muteErrors = () => vi.spyOn(console, 'error').mockImplementation(() => {});

test('a reporter can add 3 photos, which anyone can open', async () => {
  const { app, as, upload } = await setup();
  for (const position of [2, 0, 1]) {
    expect((await upload('alice', position, jpeg(`alice ${position}`))).status).toBe(201);
  }
  const seen = await as('guest', 'GET', `/reports/${ID}`);
  expect(seen.body.photos).toMatchObject([
    { position: 0, mine: false },
    { position: 1 },
    { position: 2 },
  ]);
  expect(JSON.stringify(seen.body)).not.toMatch(/userId|reporterId|thumbnailKey/);
  expect((await as('alice', 'GET', `/reports/${ID}`)).body.photos[0].mine).toBe(true);

  const { url } = seen.body.photos[1];
  expect(url).toMatch(/^http:\/\/localhost:8787\/photos\/[0-9a-f-]{36}\.jpg$/);
  const file = await app.request(url);
  expect(file.status).toBe(200);
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(jpeg('alice 1'));
  expect(file.headers.get('content-type')).toBe('image/jpeg');
  expect(file.headers.get('x-content-type-options')).toBe('nosniff');
  expect(file.headers.get('cache-control')).toContain('immutable');
});

test('a file that isn’t there is a 404', async () => {
  const { app, bucket } = await setup();
  const response = await app.request(`${API}/photos/${crypto.randomUUID()}.jpg`);
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ code: 'NOT_FOUND' });

  // R2 throws for names over 1,024 bytes, so it's only asked for names this API could have made.
  const get = vi.spyOn(bucket.files, 'get');
  for (const key of ['a'.repeat(1025), 'nope.jpg', `${crypto.randomUUID()}.html`]) {
    expect((await app.request(`${API}/photos/${key}`)).status).toBe(404);
  }
  expect(get).not.toHaveBeenCalled();
});

test('at most 3 photos per person', async () => {
  const { upload, bucket } = await setup();
  for (const position of [3, -1, 1.5, 'x']) {
    expect(await upload('alice', position)).toMatchObject({
      status: 400,
      body: { code: 'INVALID' },
    });
  }
  expect(bucket.stored.size).toBe(0);
});

test('only people who filed or joined a report can add photos', async () => {
  const { as, upload, bucket } = await setup();
  expect((await upload('guest', 0)).status).toBe(401);
  expect((await upload('bob', 0)).status).toBe(403);
  // Staff didn't report it either.
  expect((await upload('staff', 0)).status).toBe(403);
  expect(bucket.stored.size).toBe(0);

  await as('bob', 'POST', `/reports/${ID}/join`);
  expect((await upload('bob', 0)).status).toBe(201);
  // Everyone has their own 3.
  expect((await upload('alice', 0)).status).toBe(201);
});

test('photos can’t be added to a report that doesn’t exist', async () => {
  const { as } = await setup();
  expect((await as('alice', 'PUT', '/reports/AY-NNNN2345/photos/0', jpeg())).status).toBe(404);
});

test('a photo can’t be replaced', async () => {
  const { upload, bucket } = await setup();
  await upload('alice', 0, jpeg('first'));
  expect(await upload('alice', 0, jpeg('second'))).toMatchObject({
    status: 409,
    body: { code: 'PHOTO_EXISTS' },
  });
  expect([...bucket.stored.values()]).toEqual([jpeg('first')]);
});

test('the same photo can be sent again, for when the answer was lost', async () => {
  const { as, upload, bucket, queue } = await setup();
  await as('bob', 'POST', `/reports/${ID}/join`);
  const first = await upload('alice', 0, jpeg('photo'));
  const again = await upload('alice', 0, jpeg('photo'));
  expect(again).toEqual({ status: 200, body: first.body });
  expect(bucket.stored.size).toBe(1);
  expect(queue.sent.map((job) => job.type)).toEqual(['check-photo']);
  // Someone else's is a photo of its own.
  expect((await upload('bob', 0, jpeg('photo'))).status).toBe(201);

  // If its file is gone, nobody can tell whether it's the same.
  bucket.stored.clear();
  expect((await upload('alice', 0, jpeg('photo'))).status).toBe(409);
});

test('the same photo sent twice at once is saved once', async () => {
  const { app, db, people, bucket, queue } = await setup();
  // The second arrives while the first is being written to R2, past the check that it's free.
  const put = bucket.files.put;
  let second: Response | undefined;
  bucket.files.put = async (...args) => {
    bucket.files.put = put;
    second = await send();
    return put(...args);
  };
  const send = async () =>
    app.request(`${API}/api/reports/${ID}/photos/0`, {
      method: 'PUT',
      headers: { cookie: people.alice },
      body: jpeg() as BodyInit,
    });
  const first = await send();
  expect([first.status, second!.status].sort()).toEqual([201, 409]);
  expect(await db.select().from(photos)).toHaveLength(1);

  expect(queue.sent.map((job) => job.type).sort()).toEqual(['check-photo', 'delete-file']);
  const tools = { db, files: bucket.files, ai: fakeAi(() => [1]) };
  for (const job of queue.sent) expect(await queue.deliver(job, tools)).toBe('done');
  const [{ key }] = await db.select().from(photos);
  expect([...bucket.stored.keys()]).toEqual([key]);
});

test('a photo has to be a JPEG inside, whatever it’s called', async () => {
  const { upload, as, bucket } = await setup();
  const files = [
    Buffer.from('<script>alert(1)</script>'),
    Buffer.from('https://tracker.example/x.jpg'),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    // Starts like one.
    Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('<script>alert(1)</script>')]),
    Buffer.alloc(0),
  ].map((file) => new Uint8Array(file));
  for (const file of files) {
    const refused = { status: 400, body: { code: 'NOT_A_JPEG' } };
    expect(await upload('alice', 0, file)).toMatchObject(refused);
    expect(await as('alice', 'PUT', `/reports/${ID}/thumbnail`, file)).toMatchObject(refused);
  }
  expect(bucket.stored.size).toBe(0);
});

test('a JPEG needs a size and image data', () => {
  const whole = jpeg('x');
  expect(isJpeg(whole)).toBe(true);
  // From inside a larger buffer, as uploads can be.
  const larger = new Uint8Array(whole.length + 3);
  larger.set(whole, 3);
  expect(isJpeg(larger.subarray(3))).toBe(true);

  const at = (marker: number) => whole.findIndex((b, i) => b === 0xff && whole[i + 1] === marker);
  expect(isJpeg(whole.slice(0, at(0xda)))).toBe(false);
  expect(isJpeg(whole.slice(0, at(0xda) + 4))).toBe(false);
  const noHeight = whole.slice();
  noHeight.fill(0, at(0xc0) + 5, at(0xc0) + 7);
  expect(isJpeg(noHeight)).toBe(false);
  // No frame header at all.
  const noFrame = whole.slice();
  noFrame[at(0xc0) + 1] = 0xe5;
  expect(isJpeg(noFrame)).toBe(false);
});

test('whatever the app could save in Firestore still fits', () => {
  const bytesIn = (dataUri: number) =>
    Math.floor((dataUri - 'data:image/jpeg;base64,'.length) / 4) * 3;
  expect(MAX_PHOTO_BYTES).toBeGreaterThanOrEqual(bytesIn(900_000));
  expect(MAX_THUMBNAIL_BYTES).toBeGreaterThanOrEqual(bytesIn(60_000));
});

test('photos and thumbnails have a size limit', async () => {
  const { as, upload, bucket } = await setup();
  const tooLarge = { status: 413, body: { code: 'TOO_LARGE' } };
  const thumbnail = (size: number) =>
    as('alice', 'PUT', `/reports/${ID}/thumbnail`, jpeg('', size));
  expect(await upload('alice', 0, jpeg('', MAX_PHOTO_BYTES + 1))).toMatchObject(tooLarge);
  expect(await thumbnail(MAX_THUMBNAIL_BYTES + 1)).toMatchObject(tooLarge);
  expect(bucket.stored.size).toBe(0);

  expect((await upload('alice', 0, jpeg('', MAX_PHOTO_BYTES))).status).toBe(201);
  expect((await thumbnail(MAX_THUMBNAIL_BYTES)).status).toBe(200);
  expect([...bucket.stored.values()].map((file) => file.length)).toEqual([
    MAX_PHOTO_BYTES,
    MAX_THUMBNAIL_BYTES,
  ]);
});

test('only the reporter can set the thumbnail', async () => {
  const { as, bucket, row, upload } = await setup();
  const set = (person: 'alice' | 'bob' | 'staff' | 'guest', label = '') =>
    as(person, 'PUT', `/reports/${ID}/thumbnail`, jpeg(label));
  await as('bob', 'POST', `/reports/${ID}/join`);
  expect((await set('guest')).status).toBe(401);
  expect((await set('bob')).status).toBe(403);
  expect((await set('staff')).status).toBe(403);
  expect((await as('guest', 'GET', '/reports')).body.reports[0].thumbnailUrl).toBeNull();
  expect(bucket.stored.size).toBe(0);

  await upload('alice', 0, jpeg('photo'));
  const { thumbnailUrl } = (await set('alice', 'old')).body;
  for (const [person, path] of [
    ['guest', '/reports'],
    ['alice', '/reports/mine'],
    ['staff', '/staff/reports'],
  ] as const) {
    const { body } = await as(person, 'GET', path);
    expect(body.reports[0].thumbnailUrl, path).toBe(thumbnailUrl);
    expect(body.reports[0]).not.toHaveProperty('thumbnailKey');
  }

  // A new one replaces the file too.
  const newer = (await set('alice', 'new')).body.thumbnailUrl;
  expect(newer).not.toBe(thumbnailUrl);
  expect([...bucket.stored.values()]).toEqual([jpeg('photo'), jpeg('new')]);
  expect([...bucket.stored.keys()][1]).toBe((await row()).thumbnailKey);
});

test('the thumbnail needs the reporter’s first photo', async () => {
  const { as, upload, bucket, row, queue, db } = await setup();
  const set = () => as('alice', 'PUT', `/reports/${ID}/thumbnail`, jpeg('thumbnail'));
  const refused = { status: 409, body: { code: 'NO_PHOTO' } };
  // Neither someone else's first photo nor their own second one will do.
  await as('bob', 'POST', `/reports/${ID}/join`);
  await upload('bob', 0);
  await upload('alice', 1);
  expect(await set()).toMatchObject(refused);
  expect(bucket.stored.size).toBe(2);

  // Once staff delete the photo, the thumbnail can't be put back.
  const { id } = (await upload('alice', 0)).body;
  expect((await set()).status).toBe(200);
  await as('staff', 'DELETE', `/reports/${ID}/photos/${id}`);
  expect(await set()).toMatchObject(refused);

  // Not even if they delete it while the thumbnail is being written to R2.
  const again = (await upload('alice', 0)).body.id;
  const put = bucket.files.put;
  bucket.files.put = async (...args) => {
    bucket.files.put = put;
    await as('staff', 'DELETE', `/reports/${ID}/photos/${again}`);
    return put(...args);
  };
  expect(await set()).toMatchObject(refused);
  expect((await row()).thumbnailKey).toBeNull();
  const tools = { db, files: bucket.files, ai: fakeAi(() => [1]) };
  expect(await queue.deliver(queue.sent.at(-1)!, tools)).toBe('done');
  expect(bucket.stored.size).toBe(2);
});

test('only the owner or staff can delete a photo', async () => {
  const { as, upload, bucket } = await setup();
  await as('bob', 'POST', `/reports/${ID}/join`);
  const ids: string[] = [];
  for (const position of [0, 1]) ids.push((await upload('alice', position)).body.id);
  const remove = (person: 'alice' | 'bob' | 'staff' | 'guest', id: string, report = ID) =>
    as(person, 'DELETE', `/reports/${report}/photos/${id}`);
  expect((await remove('guest', ids[0])).status).toBe(401);
  expect((await remove('bob', ids[0])).status).toBe(403);
  expect((await remove('alice', ids[0], 'AY-NNNN2345')).status).toBe(404);
  expect(bucket.stored.size).toBe(2);

  expect((await remove('alice', ids[0])).status).toBe(204);
  expect((await remove('staff', ids[1])).status).toBe(204);
  expect((await remove('staff', ids[1])).status).toBe(404);
  expect(bucket.stored.size).toBe(0);
  expect((await as('alice', 'GET', `/reports/${ID}`)).body.photos).toEqual([]);
  // The place is free again.
  expect((await upload('alice', 0)).status).toBe(201);
});

test('deleting the reporter’s first photo also deletes what was made from it', async () => {
  const { as, db, upload, bucket, queue, row } = await setup();
  const { id } = (await upload('alice', 0)).body;
  const other = (await upload('alice', 1)).body.id;
  await as('alice', 'PUT', `/reports/${ID}/thumbnail`, jpeg());
  await queue.deliver(queue.sent[0], { db, files: bucket.files, ai: fakeAi(() => [1]) });
  expect((await row()).analysisStatus).toBe('done');
  expect(await db.select().from(embeddings)).toHaveLength(1);
  await db.insert(imageScores).values({ reportId: ID, otherId: ID, score: 1 });

  // Another photo leaves them alone.
  await as('staff', 'DELETE', `/reports/${ID}/photos/${other}`);
  expect((await row()).thumbnailKey).not.toBeNull();
  expect(await db.select().from(embeddings)).toHaveLength(1);

  await db.update(reports).set({ analysisCheckedBy: (await row()).reporterId });
  await as('staff', 'DELETE', `/reports/${ID}/photos/${id}`);
  expect(await row()).toMatchObject({
    thumbnailKey: null,
    analysisStatus: null,
    analysisCheckedBy: null,
    analysisUpdatedAt: null,
  });
  expect(await db.select().from(embeddings)).toHaveLength(0);
  expect(await db.select().from(imageScores)).toHaveLength(0);
  expect(bucket.stored.size).toBe(0);
});

test('if R2 can’t save a file, nothing is saved', async () => {
  const { db, upload, bucket, row } = await setup();
  const errors = muteErrors();
  bucket.failing = 'put';
  expect((await upload('alice', 0)).status).toBe(500);
  expect(errors).toHaveBeenCalled();
  expect(await db.select().from(photos)).toHaveLength(0);
  expect((await row()).analysisStatus).toBeNull();
});

test('a file R2 saved without saying so is deleted later', async () => {
  const { as, db, upload, bucket, queue, row } = await setup();
  muteErrors();
  await upload('alice', 0, jpeg('photo'));
  await as('alice', 'PUT', `/reports/${ID}/thumbnail`, jpeg('thumbnail'));
  const put = bucket.files.put;
  bucket.files.put = async (...args) => {
    await put(...args);
    throw new Error('Connection lost');
  };
  queue.sent.length = 0;
  expect((await upload('alice', 1)).status).toBe(500);
  expect((await as('alice', 'PUT', `/reports/${ID}/thumbnail`, jpeg('new'))).status).toBe(500);
  expect(bucket.stored.size).toBe(4);

  expect(queue.sent.map((job) => job.type)).toEqual(['delete-file', 'delete-file']);
  const tools = { db, files: bucket.files, ai: fakeAi(() => [1]) };
  for (const job of queue.sent) expect(await queue.deliver(job, tools)).toBe('done');
  expect([...bucket.stored.values()]).toEqual([jpeg('photo'), jpeg('thumbnail')]);
  expect((await row()).thumbnailKey).toBe([...bucket.stored.keys()][1]);
});

test('if the database can’t save a photo, its file is deleted later', async () => {
  const { db, upload, bucket, queue } = await setup();
  muteErrors();
  const transaction = db.transaction;
  db.transaction = () => Promise.reject(new Error('The database is down'));
  expect((await upload('alice', 0)).status).toBe(500);
  db.transaction = transaction;
  expect(bucket.stored.size).toBe(1);

  const [key] = bucket.stored.keys();
  expect(queue.sent).toEqual([{ type: 'delete-file', reportId: ID, key }]);
  // The transaction may not be over yet.
  expect(queue.delays).toEqual([60]);
  const tools = { db, files: bucket.files, ai: fakeAi(() => [1]) };
  expect(await queue.deliver(queue.sent[0], tools)).toBe('done');
  expect(bucket.stored.size).toBe(0);
});

describe('when the connection is lost just after a change is saved', () => {
  /** Changes are saved, or rolled back, but the API is told that they failed. */
  async function losing(outcome: 'saved' | 'rolled back') {
    const api = await setup();
    const { db, bucket, queue } = api;
    muteErrors();
    const { id } = (await api.upload('alice', 0)).body;
    const thumbnail = (label: string) =>
      api.as('alice', 'PUT', `/reports/${ID}/thumbnail`, jpeg(label));
    await thumbnail('old');
    const transaction = db.transaction.bind(db);
    const lose = async (request: () => Promise<{ status: number }>) => {
      queue.sent.length = queue.delays.length = 0;
      db.transaction = (async (run: Parameters<typeof transaction>[0]) => {
        await transaction(async (tx) => {
          await run(tx);
          if (outcome === 'rolled back') throw new Error('Rolled back');
        });
        throw new Error('Connection lost');
      }) as typeof db.transaction;
      expect((await request()).status).toBe(500);
      db.transaction = transaction;
      expect(queue.delays).toEqual(queue.sent.map(() => 60));
      const tools = { db, files: bucket.files, ai: fakeAi(() => [1]) };
      for (const job of queue.sent) expect(await queue.deliver(job, tools)).toBe('done');
    };
    const remove = () => api.as('staff', 'DELETE', `/reports/${ID}/photos/${id}`);
    return { ...api, thumbnail, lose, remove };
  }

  test('a photo is kept and still checked', async () => {
    const { upload, remove, lose, bucket, row } = await losing('saved');
    await remove();
    await lose(() => upload('alice', 0));
    expect(bucket.stored.size).toBe(1);
    expect((await row()).analysisStatus).toBe('done');
  });

  test('a new thumbnail is kept, and the old one’s file deleted', async () => {
    const { thumbnail, lose, bucket } = await losing('saved');
    await lose(() => thumbnail('new'));
    expect([...bucket.stored.values()]).toEqual([jpeg(), jpeg('new')]);
  });

  test('a deleted photo’s files are deleted', async () => {
    const { remove, lose, bucket } = await losing('saved');
    await lose(remove);
    expect(bucket.stored.size).toBe(0);
  });

  test('files still in use are kept if it was rolled back instead', async () => {
    const { thumbnail, remove, lose, bucket } = await losing('rolled back');
    await lose(() => thumbnail('new'));
    await lose(remove);
    expect([...bucket.stored.values()]).toEqual([jpeg(), jpeg('old')]);
  });
});

test('a file R2 can’t delete is deleted later', async () => {
  const { as, db, upload, bucket, queue } = await setup();
  muteErrors();
  const { id } = (await upload('alice', 1)).body;
  bucket.failing = 'delete';
  expect((await as('alice', 'DELETE', `/reports/${ID}/photos/${id}`)).status).toBe(204);
  expect(queue.sent).toMatchObject([{ type: 'delete-file', reportId: ID }]);

  const tools = { db, files: bucket.files, ai: fakeAi(() => [1]) };
  expect(await queue.deliver(queue.sent[0], tools, 9)).toBe('retry');
  bucket.failing = null;
  expect(await queue.deliver(queue.sent[0], tools, 10)).toBe('done');
  expect(bucket.stored.size).toBe(0);
});

test('staff can see the photos of a whole group, with whose they are', async () => {
  const { as, db, upload } = await setup();
  const bob = (await db.query.user.findFirst({ where: eq(user.email, 'bob@example.com') }))!.id;
  const child = 'AY-CHYLD234';
  await as('bob', 'POST', '/reports', {
    id: child,
    category: 'road',
    description: '',
    danger: false,
    street: 'Rizal St',
    area: 'Poblacion',
    latitude: 10.33,
    longitude: 123.89,
    accuracy: 5,
  });
  await as('bob', 'PUT', `/reports/${child}/photos/0`, jpeg());
  await upload('alice', 0);
  await db.update(reports).set({ mergedInto: ID }).where(eq(reports.id, child));

  const path = `/staff/reports/${ID}/photos`;
  expect((await as('alice', 'GET', path)).status).toBe(403);
  const { body } = await as('staff', 'GET', path);
  expect(body.photos).toMatchObject([
    { reportId: ID, position: 0, url: expect.stringContaining('/photos/') },
    { reportId: child, position: 0, userId: bob },
  ]);
  expect(body.photos[0]).not.toHaveProperty('key');

  // Like the other staff routes, it takes the lead's id.
  expect(await as('staff', 'GET', `/staff/reports/${child}/photos`)).toMatchObject({
    status: 409,
    body: { code: 'MERGED', mergedInto: ID },
  });
  expect((await as('staff', 'GET', '/staff/reports/AY-NNNN2345/photos')).status).toBe(404);
});
