import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, type ApiOptions } from '../lib/api';
import { POLL_MS } from '../lib/poll';
import type { DraftPhoto, Report } from './reports';
import { GUEST, ReportsFeed, type ReportView } from './reports-feed';

vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
}));

const HERE = { latitude: 10.333, longitude: 123.896 };
/** About `metres` north of HERE. */
const north = (metres: number) => ({ latitude: HERE.latitude + metres / 111_195 });

const report = (id: string, changes: Partial<Report> = {}): Report => ({
  id,
  title: 'Road damage on Gorordo Ave',
  category: 'road',
  description: 'A deep hole.',
  danger: false,
  street: 'Gorordo Ave',
  area: 'Lahug',
  ...HERE,
  thumbnailUrl: null,
  status: 'received',
  statusNote: null,
  assignedTo: null,
  verifiedAt: null,
  resolvedAt: null,
  awaitingConfirmation: false,
  reportCount: 1,
  confirmStillThere: 0,
  confirmFixed: 0,
  mergedInto: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  mine: false,
  ...changes,
});
const photo = (name: string): DraftPhoto => ({ uri: `file:///${name}.jpg`, takenAt: '9:41 AM' });

type Request = { route: string; body: unknown; signal?: AbortSignal };
let requests: Request[];
/** By route. A test can change what the API answers; an error is thrown. */
let answers: Record<string, (request: Request) => unknown>;
let failures: string[];
let feed: ReportsFeed;

const offline = () => {
  throw new ApiError(0, 'OFFLINE', 'Couldn’t reach the server.');
};
const refuse = (status: number, code: string, mergedInto?: string) => (): never => {
  throw new ApiError(status, code, `Refused: ${code}`, mergedInto);
};
const routes = (method = '') =>
  requests.map(({ route }) => route).filter((route) => route.startsWith(method));
const uploads = () => routes('PUT').map((route) => route.split('/').slice(4).join('/'));
const bodiesOf = (route: string) =>
  requests.filter((request) => request.route === route).map(({ body }) => body);
const settle = () => vi.advanceTimersByTimeAsync(0);

/** Keeps the person's photos for a report, like the API: only the same photo can be sent again. */
function photosOn(id: string, ...before: string[]) {
  const saved = [...before];
  for (const position of [0, 1, 2]) {
    answers[`PUT /api/reports/${id}/photos/${position}`] = ({ body }) => {
      const sent = new TextDecoder().decode(body as Uint8Array);
      if ((saved[position] ??= sent) !== sent) refuse(409, 'PHOTO_EXISTS')();
    };
  }
  return saved;
}
const errorOf = (action: Promise<unknown>) => action.catch((error: unknown) => error as ApiError);

const OPEN = 'GET /api/reports';
const MINE = 'GET /api/reports/mine';
const FILE = 'POST /api/reports';
const A = 'AY-AAAAAAAA';
const B = 'AY-BBBBBBBB';

/** Files what's sent, like the API: a second time changes nothing. */
let filed: Record<string, Report>;
const file = ({ body }: Request) => {
  const { accuracy: _, differentFrom: __, ...fields } = body as Report & Record<string, unknown>;
  return (filed[fields.id] ??= report(fields.id, { ...fields, mine: true }));
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  [requests, failures, filed] = [[], [], {}];
  answers = {
    [OPEN]: () => ({ reports: [] }),
    [MINE]: () => ({ reports: [] }),
    'GET /api/settings': () => ({ duplicates: { radiusMeters: 30 } }),
    [FILE]: file,
  };
  feed = new ReportsFeed({
    async request<T>(path: string, { method = 'GET', body, signal }: ApiOptions = {}) {
      const request = { route: `${method} ${path}`, body, signal };
      requests.push(request);
      const answer = answers[request.route];
      if (!answer && method !== 'PUT') throw new Error(`No answer for ${request.route}`);
      return (await answer?.(request)) as T;
    },
    encodePhoto: async ({ uri }) => new TextEncoder().encode(`full ${uri}`),
    encodeThumbnail: async ({ uri }) => new TextEncoder().encode(`small ${uri}`),
    onUploadFailed: (message) => failures.push(message),
  });
  feed.browse('ana');
  await settle();
});
afterEach(() => {
  feed.browse(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const fillIn = (...photos: string[]) =>
  feed.editDraft({
    photos: photos.map(photo),
    category: 'road',
    description: ' A deep hole. ',
    danger: true,
    place: { ...HERE, accuracy: 8, street: 'Gorordo Ave', area: 'Lahug' },
  });

describe('the lists', () => {
  const ids = () => ({
    open: feed.getState().lists?.open.map(({ id }) => id),
    mine: feed.getState().lists?.mine.map(({ id }) => id),
  });

  it('keeps them up to date', async () => {
    expect(ids()).toEqual({ open: [], mine: [] });
    answers[OPEN] = () => ({ reports: [report(A)] });
    answers[MINE] = () => ({ reports: [report(B, { mine: true, status: 'resolved' })] });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(ids()).toEqual({ open: [A], mine: [B] });
  });

  it('asks nothing about their own reports for guests', async () => {
    requests = [];
    feed.browse(GUEST);
    await settle();
    expect(routes()).toEqual([OPEN]);
    expect(feed.getState().lists).toEqual({ open: [], mine: [] });
  });

  it('keeps what’s shown when a refresh fails, and says so until one works', async () => {
    answers[OPEN] = () => ({ reports: [report(A)] });
    await feed.refresh();
    answers[MINE] = offline;
    await feed.refresh();
    expect(ids().open).toEqual([A]);
    expect(feed.getState().error?.code).toBe('OFFLINE');
    answers[MINE] = () => ({ reports: [] });
    await feed.refresh();
    expect(feed.getState().error).toBeNull();
  });

  it('knows a failed first load from having no reports', async () => {
    answers[OPEN] = offline;
    feed.browse('ben');
    expect(feed.getState()).toMatchObject({ lists: null, error: null });
    await settle();
    expect(feed.getState()).toMatchObject({ lists: null, error: { code: 'OFFLINE' } });
  });

  it('never shows an answer to someone else', async () => {
    const late = Promise.withResolvers<unknown>();
    answers[MINE] = () => late.promise;
    feed.refresh();
    answers[MINE] = () => ({ reports: [] });
    feed.browse('ben');
    expect(feed.getState().lists).toBeNull();
    await settle();
    late.resolve({ reports: [report(A, { mine: true })] });
    await settle();
    expect(ids()).toEqual({ open: [], mine: [] });
  });

  it('leaves the screens alone when nothing changed', async () => {
    const before = feed.getState().lists;
    await feed.refresh();
    expect(feed.getState().lists).toBe(before);
  });

  it('shows a change at once, and an answer from before it never replaces it', async () => {
    const asked = report(A, { mine: true, status: 'resolved', awaitingConfirmation: true });
    answers[MINE] = () => ({ reports: [asked] });
    await feed.refresh();
    const old = Promise.withResolvers<unknown>();
    answers[MINE] = () => old.promise;
    feed.refresh();

    const reopened = { ...asked, status: 'in_progress', awaitingConfirmation: false } as Report;
    answers[`POST /api/reports/${A}/answer-fix`] = () => reopened;
    // The load after the change fails, so only the change itself can show it.
    answers[MINE] = offline;
    await feed.answerFix(A, false);
    expect(bodiesOf(`POST /api/reports/${A}/answer-fix`)).toEqual([{ fixed: false }]);
    old.resolve({ reports: [asked] });
    await settle();
    expect(feed.getState().lists).toEqual({ open: [reopened], mine: [reopened] });

    // The same as the last load that worked, so it only shows if the change isn't forgotten.
    answers[MINE] = () => ({ reports: [asked] });
    await feed.refresh();
    expect(feed.getState().lists).toEqual({ open: [], mine: [asked] });
  });

  it('loads them again when a change is refused', async () => {
    answers[`POST /api/reports/${A}/answer-fix`] = refuse(409, 'NOT_AWAITING_ANSWER');
    requests = [];
    expect(await errorOf(feed.answerFix(A, true))).toMatchObject({ code: 'NOT_AWAITING_ANSWER' });
    expect(routes('GET')).toEqual([OPEN, MINE]);
  });
});

describe('one report', () => {
  const detail = (changes: Partial<Report> = {}) => ({
    ...report(A, changes),
    myAnswer: null,
    photos: [{ id: 'p1', url: 'https://api/photos/p1' }],
  });
  let views: ReportView[];
  let stop: () => void;
  const watch = async () => {
    views = [];
    stop = feed.watch(A, (view) => views.push(view));
    await settle();
  };
  afterEach(() => stop());

  it('loads right away, and again after a while', async () => {
    answers[`GET /api/reports/${A}`] = () => detail();
    await watch();
    expect(views).toEqual([{ report: detail(), error: null }]);
    answers[`GET /api/reports/${A}`] = () => detail({ status: 'verified' });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(views.at(-1)?.report?.status).toBe('verified');
  });

  it('keeps it when a refresh fails, but not when it’s gone', async () => {
    answers[`GET /api/reports/${A}`] = () => detail();
    await watch();
    answers[`GET /api/reports/${A}`] = offline;
    await feed.refresh();
    expect(views.at(-1)).toMatchObject({ report: { id: A }, error: { code: 'OFFLINE' } });
    answers[`GET /api/reports/${A}`] = refuse(404, 'NOT_FOUND');
    await feed.refresh();
    expect(views.at(-1)).toMatchObject({ report: null, error: { status: 404 } });
  });

  it('shows the person’s answer at once, with the photos it had', async () => {
    answers[`GET /api/reports/${A}`] = () => detail();
    await watch();
    answers[`GET /api/reports/${A}`] = offline;
    answers[`POST /api/reports/${A}/confirm`] = () => ({
      ...report(A, { confirmStillThere: 1 }),
      myAnswer: 'still_there',
    });
    await feed.confirm(A, 'still_there');
    await settle();
    const { photos } = detail();
    expect(views.at(-1)?.report).toMatchObject({
      confirmStillThere: 1,
      myAnswer: 'still_there',
      photos,
    });
  });

  it('stops when its screen closes', async () => {
    answers[`GET /api/reports/${A}`] = () => detail();
    await watch();
    stop();
    requests = [];
    await feed.refresh();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(routes()).not.toContain(`GET /api/reports/${A}`);
    expect(views).toHaveLength(1);
  });
});

describe('looking for similar reports', () => {
  const find = async () => (await feed.findSimilar()).map(({ report: { id } }) => id);

  it('finds the same category within the distance that staff set', async () => {
    fillIn('one');
    answers['GET /api/settings'] = () => ({ duplicates: { radiusMeters: 50 } });
    answers[OPEN] = () => ({
      reports: [
        report('AY-FAR22222', north(51)),
        report('AY-NEAR2222', north(49)),
        report('AY-LAMP2222', { category: 'streetlight' }),
        report('AY-NEXT2222', north(3)),
      ],
    });
    expect(await find()).toEqual(['AY-NEXT2222', 'AY-NEAR2222']);
    expect(feed.getState().similar[1].distance).toBeCloseTo(49);
  });

  it('puts fixed ones last, and leaves out merged and removed ones', async () => {
    fillIn('one');
    answers[OPEN] = () => ({ reports: [report(A, north(20)), report(B, north(10))] });
    answers[MINE] = () => ({
      reports: [
        report(A, { ...north(20), mine: true }),
        report('AY-FIXED222', { mine: true, status: 'resolved' }),
        report('AY-MERGED22', { mine: true, mergedInto: B }),
        report('AY-REMQVED2', { mine: true, status: 'removed' }),
      ],
    });
    expect(await find()).toEqual([B, A, 'AY-FIXED222']);
  });

  it('asks nothing when the draft arrived already', async () => {
    fillIn('one');
    const { id } = feed.getState().draft;
    answers[OPEN] = () => ({ reports: [report(A), report(id, { mine: true })] });
    expect(await find()).toEqual([]);
  });

  it('fails without a connection, and keeps the draft', async () => {
    fillIn('one');
    answers['GET /api/settings'] = offline;
    expect(await errorOf(feed.findSimilar())).toMatchObject({ code: 'OFFLINE' });
    expect(feed.getState().draft.photos).toHaveLength(1);
  });
});

describe('sending a report', () => {
  it('files it, then sends its photos, with the thumbnail after the first', async () => {
    fillIn('one', 'two', 'three');
    const { id } = feed.getState().draft;
    expect(await feed.send(B)).toEqual({ id, asWritten: true });
    expect(bodiesOf(FILE)).toEqual([
      {
        id,
        category: 'road',
        description: 'A deep hole.',
        danger: true,
        ...HERE,
        street: 'Gorordo Ave',
        area: 'Lahug',
        accuracy: 8,
        differentFrom: B,
      },
    ]);
    expect(feed.getState().uploads[id]).toEqual({ busy: true, error: null, canRetry: false });
    await settle();
    expect(uploads()).toEqual(['photos/0', 'thumbnail', 'photos/1', 'photos/2']);
    const text = requests
      .filter(({ route }) => route.startsWith('PUT'))
      .map(({ body }) => new TextDecoder().decode(body as Uint8Array));
    expect(text).toEqual([
      'full file:///one.jpg',
      'small file:///one.jpg',
      'full file:///two.jpg',
      'full file:///three.jpg',
    ]);
    expect(feed.getState().uploads).toEqual({});
    expect(failures).toEqual([]);
  });

  it('shows it at once, and starts a new draft', async () => {
    fillIn('one');
    const { id } = await feed.send();
    expect(feed.getState().lists).toMatchObject({ open: [{ id }], mine: [{ id }] });
    expect(feed.getState().draft).toMatchObject({ photos: [], category: null, place: null });
    expect(feed.getState().draft.id).not.toBe(id);
  });

  it('files it once when the answer is lost', async () => {
    fillIn('one');
    answers[FILE] = (request) => {
      file(request);
      return offline();
    };
    expect(await errorOf(feed.send())).toMatchObject({ code: 'OFFLINE' });
    expect(feed.getState().draft.photos).toHaveLength(1);
    answers[FILE] = file;
    const { id, asWritten } = await feed.send();
    await settle();
    expect(Object.keys(filed)).toEqual([id]);
    expect(asWritten).toBe(true);
    expect(uploads()).toEqual(['photos/0', 'thumbnail']);
  });

  it.each([
    { description: 'A much deeper hole.' },
    { danger: false },
    { category: 'drainage' as const },
    { place: { ...HERE, ...north(5), accuracy: 0, street: 'Gorordo Ave', area: 'Lahug' } },
    { place: { ...HERE, longitude: 123.897, accuracy: 0, street: 'Gorordo Ave', area: 'Lahug' } },
  ])('says so when it was filed without the change to %o', async (change) => {
    fillIn('one');
    answers[FILE] = (request) => {
      file(request);
      return offline();
    };
    await errorOf(feed.send());
    answers[FILE] = file;
    feed.editDraft(change);
    expect(await feed.send()).toMatchObject({ asWritten: false });
  });

  it('takes another id when someone else has it', async () => {
    fillIn('one');
    const taken = feed.getState().draft.id;
    answers[FILE] = (request) =>
      (request.body as Report).id === taken ? refuse(409, 'ID_TAKEN')() : file(request);
    const { id } = await feed.send();
    expect(id).not.toBe(taken);
    await settle();
    expect(routes('PUT')[0]).toBe(`PUT /api/reports/${id}/photos/0`);
  });

  it('sends the photos once when it’s sent twice at the same time', async () => {
    fillIn('one', 'two');
    await Promise.all([feed.send(), feed.send()]);
    await settle();
    expect(Object.keys(filed)).toHaveLength(1);
    expect(uploads()).toEqual(['photos/0', 'thumbnail', 'photos/1']);
  });

  it('leaves the next draft alone when a second answer comes in late', async () => {
    fillIn('one');
    const late = Promise.withResolvers<void>();
    answers[FILE] = (request) => late.promise.then(() => file(request));
    const second = feed.send();
    answers[FILE] = file;
    await feed.send();
    fillIn('two');
    feed.editDraft({ danger: false });
    late.resolve();
    // It isn't compared with the next one either.
    expect(await second).toMatchObject({ asWritten: true });
    expect(feed.getState().draft.photos).toEqual([photo('two')]);
  });

  it('shortens an address that’s too long for the API', async () => {
    fillIn('one');
    const place = { ...feed.getState().draft.place!, street: 'x'.repeat(150) };
    feed.editDraft({ place });
    await feed.send();
    expect(bodiesOf(FILE)).toMatchObject([{ street: 'x'.repeat(100) }]);
  });
});

describe('photos that can’t be sent', () => {
  const put = (id: string, path: string) => `PUT /api/reports/${id}/${path}`;

  it('goes on where it was when the person tries again', async () => {
    fillIn('one', 'two', 'three');
    const { id } = feed.getState().draft;
    answers[put(id, 'photos/1')] = offline;
    await feed.send();
    await settle();
    expect(feed.getState().uploads[id]).toMatchObject({ busy: false, canRetry: true });
    expect(failures).toEqual(['Couldn’t reach the server.']);

    requests = [];
    delete answers[put(id, 'photos/1')];
    feed.retryUpload(id);
    feed.retryUpload(id);
    await settle();
    expect(uploads()).toEqual(['photos/1', 'photos/2']);
    expect(feed.getState().uploads).toEqual({});
  });

  it('doesn’t add a photo twice when only the answer was lost', async () => {
    fillIn('one', 'two');
    const { id } = feed.getState().draft;
    const saved = photosOn(id);
    const encode = vi.spyOn(TextEncoder.prototype, 'encode');
    const save = answers[put(id, 'photos/0')];
    answers[put(id, 'photos/0')] = (request) => {
      save(request);
      return offline();
    };
    await feed.send();
    await settle();
    requests = [];
    answers[put(id, 'photos/0')] = save;
    feed.retryUpload(id);
    await settle();
    expect(uploads()).toEqual(['photos/0', 'thumbnail', 'photos/1']);
    expect(saved).toEqual(['full file:///one.jpg', 'full file:///two.jpg']);
    // The two photos and the thumbnail: shrinking one again could give other bytes.
    expect(encode).toHaveBeenCalledTimes(3);
    expect(failures).toHaveLength(1);
  });

  it.each([
    ['refused', ['thumbnail']],
    ['impossible to make', []],
  ])('sends the others when the thumbnail is %s', async (_, tried) => {
    fillIn('one', 'two');
    const { id } = feed.getState().draft;
    answers[put(id, 'thumbnail')] = refuse(409, 'NO_PHOTO');
    if (tried.length === 0) {
      vi.spyOn(TextEncoder.prototype, 'encode')
        .mockImplementationOnce(() => new Uint8Array(1))
        .mockImplementationOnce(() => {
          throw new Error('out of memory');
        });
    }
    await feed.send();
    await settle();
    expect(uploads()).toEqual(['photos/0', ...tried, 'photos/1']);
    expect(feed.getState().uploads).toEqual({});
  });

  it('tries the thumbnail again without the photo', async () => {
    fillIn('one');
    const { id } = feed.getState().draft;
    answers[put(id, 'thumbnail')] = offline;
    await feed.send();
    await settle();
    requests = [];
    delete answers[put(id, 'thumbnail')];
    feed.retryUpload(id);
    await settle();
    expect(uploads()).toEqual(['thumbnail']);
  });

  it('sends the others when one can’t be read, and says so', async () => {
    fillIn('broken', 'two');
    vi.spyOn(TextEncoder.prototype, 'encode').mockImplementationOnce(() => {
      throw new Error('not an image');
    });
    const { id } = await feed.send();
    await settle();
    expect(uploads()).toEqual(['photos/0', 'thumbnail']);
    expect(feed.getState().uploads[id]).toEqual({
      busy: false,
      error: 'A photo couldn’t be read.',
      canRetry: false,
    });
  });

  it('never sends them as someone else', async () => {
    fillIn('one', 'two');
    const { id } = feed.getState().draft;
    const first = Promise.withResolvers<void>();
    answers[put(id, 'photos/0')] = () => first.promise;
    await feed.send();
    await settle();
    feed.browse(null);
    feed.browse('ben');
    first.resolve();
    await settle();
    expect(uploads()).toEqual(['photos/0']);
    expect(feed.getState().uploads).toEqual({});
  });

  it('keeps them for when the same person signs in again', async () => {
    fillIn('one', 'two');
    const { id } = feed.getState().draft;
    const first = Promise.withResolvers<void>();
    answers[put(id, 'photos/0')] = () => first.promise;
    await feed.send();
    await settle();
    feed.browse(GUEST);
    first.resolve();
    await settle();
    expect(uploads()).toEqual(['photos/0']);
    feed.browse('ana');
    feed.retryUpload(id);
    await settle();
    expect(uploads()).toEqual(['photos/0', 'thumbnail', 'photos/1']);
  });
});

describe('joining a similar report', () => {
  const JOIN = `POST /api/reports/${A}/join`;

  it('sends the photos to it, after the ones the person added before', async () => {
    fillIn('one', 'two');
    answers[JOIN] = () => report(A, { mine: true, reportCount: 2, thumbnailUrl: 'https://api/t' });
    answers[`PUT /api/reports/${A}/photos/0`] = refuse(409, 'PHOTO_EXISTS');
    expect(await feed.join(A)).toEqual({ id: A });
    await settle();
    expect(routes('POST')).toEqual([JOIN]);
    expect(uploads()).toEqual(['photos/0', 'photos/1', 'photos/2']);
    expect(failures).toEqual([]);
    expect(feed.getState().draft.photos).toEqual([]);
  });

  it.each([
    ['there’s no connection', () => {}],
    ['the session ends first', () => feed.browse(GUEST)],
  ])('keeps a photo that didn’t arrive apart from an older one when %s', async (_, interrupt) => {
    fillIn('new');
    answers[JOIN] = () => report(A, { mine: true });
    const saved = photosOn(A, 'old');
    const first = answers[`PUT /api/reports/${A}/photos/0`];
    answers[`PUT /api/reports/${A}/photos/0`] = offline;
    await feed.join(A);
    interrupt();
    await settle();
    expect(feed.getState().uploads[A]).toMatchObject({ busy: false, canRetry: true });

    answers[`PUT /api/reports/${A}/photos/0`] = first;
    feed.browse('ana');
    feed.retryUpload(A);
    await settle();
    expect(saved).toEqual(['old', 'full file:///new.jpg']);
    // It would show a photo that isn't the reporter's first.
    expect(uploads()).not.toContain('thumbnail');
    expect(feed.getState().uploads).toEqual({});
  });

  it('makes the thumbnail when the reporter’s first photo hadn’t arrived', async () => {
    fillIn('one', 'two');
    answers[JOIN] = () => report(A, { mine: true });
    await feed.join(A);
    await settle();
    expect(uploads()).toEqual(['photos/0', 'thumbnail', 'photos/1']);
  });

  it('says so when the person has no room left for photos', async () => {
    fillIn('one');
    answers[JOIN] = () => report(A, { mine: true });
    for (const position of [0, 1, 2]) {
      answers[`PUT /api/reports/${A}/photos/${position}`] = refuse(409, 'PHOTO_EXISTS');
    }
    await feed.join(A);
    await settle();
    expect(feed.getState().uploads[A]).toEqual({
      busy: false,
      error: 'You’ve already added 3 photos to this report.',
      canRetry: false,
    });
  });

  it('starts afresh when the person joins again', async () => {
    fillIn('broken');
    vi.spyOn(TextEncoder.prototype, 'encode').mockImplementationOnce(() => {
      throw new Error('not an image');
    });
    answers[JOIN] = () => report(A, { mine: true, thumbnailUrl: 'https://api/t' });
    await feed.join(A);
    await settle();
    expect(feed.getState().uploads[A].canRetry).toBe(false);
    fillIn('good');
    await feed.join(A);
    await settle();
    expect(uploads()).toEqual(['photos/0']);
    expect(feed.getState().uploads).toEqual({});
  });

  it('offers the group when it was merged meanwhile, also from far away', async () => {
    fillIn('one');
    answers[JOIN] = refuse(409, 'MERGED', B);
    answers[OPEN] = () => ({ reports: [report('AY-CCCCCCCC')] });
    answers[`GET /api/reports/${B}`] = () => report(B, north(400));
    expect(await errorOf(feed.join(A))).toMatchObject({
      code: 'MERGED',
      message: 'LGU staff just combined that report with this one.',
    });
    expect(feed.getState().similar.map(({ report: { id } }) => id)).toEqual([B, 'AY-CCCCCCCC']);
    expect(feed.getState().draft.photos).toHaveLength(1);
  });

  it('doesn’t offer the group when staff removed it', async () => {
    fillIn('one');
    answers[JOIN] = refuse(409, 'MERGED', B);
    answers[`GET /api/reports/${B}`] = () => report(B, { status: 'removed' });
    expect(await errorOf(feed.join(A))).toMatchObject({ message: 'Refused: MERGED' });
    expect(feed.getState().similar).toEqual([]);
  });

  it.each([
    [409, 'REMOVED'],
    [409, 'RESOLVED'],
    [404, 'NOT_FOUND'],
  ])('looks again when it’s gone (%s %s)', async (status, code) => {
    fillIn('one');
    answers[OPEN] = () => ({ reports: [report(A)] });
    await feed.findSimilar();
    answers[OPEN] = () => ({ reports: [] });
    answers[JOIN] = refuse(status, code);
    expect(await errorOf(feed.join(A))).toMatchObject({ code });
    expect(feed.getState().similar).toEqual([]);
    expect(feed.getState().draft.photos).toHaveLength(1);
  });
});

describe('the report being filled in', () => {
  it('is still there after the session ended', () => {
    fillIn('one');
    const { draft } = feed.getState();
    feed.browse(null);
    feed.browse(GUEST);
    feed.browse(null);
    feed.browse('ana');
    expect(feed.getState().draft).toBe(draft);
  });

  it('isn’t there for someone else', () => {
    fillIn('one');
    feed.browse(null);
    feed.browse('ben');
    expect(feed.getState().draft.photos).toEqual([]);
    feed.browse('ana');
    expect(feed.getState().draft.photos).toEqual([]);
  });

  it('stays when the session ends just before the answer', async () => {
    fillIn('one');
    const sending = errorOf(feed.send());
    feed.browse(null);
    expect(await sending).toMatchObject({ code: 'SIGNED_OUT' });
    feed.browse('ana');
    expect(feed.getState().draft.photos).toHaveLength(1);
    await feed.send();
    expect(Object.keys(filed)).toHaveLength(1);
  });
});
