import { ApiError, type ApiOptions } from '../lib/api';
import { poll, type Polling } from '../lib/poll';
import {
  metresBetween,
  newDraft,
  newReportId,
  type Confirmation,
  type Draft,
  type DraftPhoto,
  type Report,
  type ReportDetail,
} from './reports';

export const MAX_PHOTOS = 3;

/** Who's looking, for people without an account. */
export const GUEST = 'guest';

export type SimilarReport = { report: Report; distance: number };

/** What a report's own screen shows. */
export type ReportView = {
  /** Null until it has loaded, or if it's gone. */
  report: ReportDetail | null;
  /** Why it couldn't be loaded, or refreshed. */
  error: ApiError | null;
};

/** Photos on their way to a report that has been sent. */
export type Upload = {
  /** Still being sent; if not, some couldn't be. */
  busy: boolean;
  /** Why not. */
  error: string | null;
  /** Whether trying again can help. */
  canRetry: boolean;
};

export type FeedState = {
  /** Null until they've loaded. `open` is what the map shows; `mine` has closed reports too. */
  lists: { open: Report[]; mine: Report[] } | null;
  /** Why the last refresh failed. `lists` is then from before that. */
  error: ApiError | null;
  draft: Draft;
  /** Reports that look like the draft, best match first, from the last check. */
  similar: SimilarReport[];
  /** By report id. Gone once all photos are there. */
  uploads: Record<string, Upload>;
};

type Services = {
  /** Calls the API as whoever is signed in: session.request(). */
  request: <T>(path: string, options?: ApiOptions) => Promise<T>;
  encodePhoto: (photo: DraftPhoto) => Promise<Uint8Array>;
  encodeThumbnail: (photo: DraftPhoto) => Promise<Uint8Array>;
  /** The person may have left the report by then. */
  onUploadFailed: (message: string) => void;
};

/** Photos can take a while on a slow connection, and nobody has to wait for them. */
const PHOTO_TIMEOUT_MS = 120_000;

/** What's left to send of someone's photos for a report. */
type Job = {
  busy: boolean;
  queue: DraftPhoto[];
  /** Where the first of the queue goes. The API has 3 positions per person and report. */
  position: number;
  /** An earlier try to put that photo there got no clear answer, so it may be there already. */
  unsure: boolean;
  /** Make the report's thumbnail from the photo at position 0. */
  makeThumbnail: boolean;
  /** That photo, once it's there. */
  thumbnailOf: DraftPhoto | null;
  /** Photos that will never be added, and why. */
  lost: string | null;
};

type Watcher = { id: string; polling: Polling; update: (report: Report) => void };

const isOpen = (report: Report) =>
  !report.mergedInto && report.status !== 'resolved' && report.status !== 'removed';

const toApiError = (error: unknown) =>
  error instanceof ApiError
    ? error
    : new ApiError(0, 'UNKNOWN', 'Something went wrong. Please try again.');

/** `reports` with this one's newest version, on top if it's new. */
const withReport = (reports: Report[], report: Report) =>
  reports.some(({ id }) => id === report.id)
    ? reports.map((old) => (old.id === report.id ? report : old))
    : [report, ...reports];

/**
 * Reports from the API, kept up to date while the app is open, and what the person does with them. It
 * also keeps the report being filled in, so that a lost connection or an ended session doesn't lose it.
 */
export class ReportsFeed {
  #services: Services;
  #state: FeedState = { lists: null, error: null, draft: newDraft(), similar: [], uploads: {} };
  #listeners = new Set<() => void>();
  /** A user's id, GUEST, or null on the sign-in screen. */
  #viewer: string | null = null;
  /** Whose draft and photos these are. */
  #owner: string | null = null;
  #polling: Polling | null = null;
  /** The lists as they were last loaded, or empty if they changed after that. */
  #shown = '';
  #watchers = new Set<Watcher>();
  /** By report id. */
  #jobs = new Map<string, Job>();

  constructor(services: Services) {
    this.#services = services;
  }

  getState = () => this.#state;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** Loads the lists for a user, GUEST, or nobody (null), and keeps them up to date. */
  browse(viewer: string | null) {
    if (viewer === this.#viewer) return;
    this.#polling?.stop();
    this.#polling = null;
    this.#viewer = viewer;
    this.#shown = '';
    this.#set({ lists: null, error: null });
    if (!viewer) return;
    // A session can end while someone fills in a report. It's still there when they sign in again, but
    // not for anyone else.
    if (viewer !== GUEST && viewer !== this.#owner) {
      this.#owner = viewer;
      this.#jobs = new Map();
      this.#set({ draft: newDraft(), similar: [], uploads: {} });
    }
    this.#polling = poll(
      (signal) => this.#loadLists(signal),
      (lists) => {
        // Most of the time nothing changed. Then leave the screens alone.
        const text = JSON.stringify(lists);
        if (text !== this.#shown) this.#set({ lists, error: null });
        else if (this.#state.error) this.#set({ error: null });
        this.#shown = text;
      },
      (error) => {
        console.warn('[reports] Could not load reports:', error);
        this.#set({ error: toApiError(error) });
      },
    );
  }

  /** Loads what's on the screens again now. */
  refresh = async () => {
    await Promise.all([
      this.#polling?.refresh(),
      ...[...this.#watchers].map(({ polling }) => polling.refresh()),
    ]);
  };

  /** Loads one report with its photos, and keeps it up to date. Returns a function that stops. */
  watch(id: string, show: (view: ReportView) => void) {
    let view: ReportView = { report: null, error: null };
    const set = (changes: Partial<ReportView>) => show((view = { ...view, ...changes }));
    const watcher: Watcher = {
      id,
      polling: poll(
        (signal) => this.#services.request<ReportDetail>(pathOf(id), { signal }),
        (report) => set({ report, error: null }),
        (error) => {
          console.warn(`[reports] Could not load ${id}:`, error);
          const gone = error instanceof ApiError && error.status === 404;
          set({ error: toApiError(error), ...(gone && { report: null }) });
        },
      ),
      // Photos and the person's answer aren't in every answer. The ones that were showing stay.
      update: (report) => view.report && set({ report: { ...view.report, ...report } }),
    };
    this.#watchers.add(watcher);
    return () => {
      watcher.polling.stop();
      this.#watchers.delete(watcher);
    };
  }

  /** "Is it still there?" `id` is the group's lead. */
  confirm(id: string, value: Confirmation) {
    return this.#change(`${pathOf(id)}/confirm`, { value });
  }

  /** "LGU marked this fixed. Is it?" */
  answerFix(id: string, fixed: boolean) {
    return this.#change(`${pathOf(id)}/answer-fix`, { fixed });
  }

  editDraft(changes: Partial<Draft>) {
    this.#set({ draft: { ...this.#state.draft, ...changes } });
  }

  /**
   * Looks for reports that may be about the same problem as the draft (FR-10): the same category, as
   * close as staff set for duplicates. Asks the API now, so it also finds out if there's no connection.
   */
  async findSimilar(): Promise<SimilarReport[]> {
    const { id, category, place } = this.#state.draft;
    const [{ open, mine }, settings] = await Promise.all([
      this.#loadLists(),
      this.#services.request<{ duplicates: { radiusMeters: number } }>('/api/settings'),
    ]);
    const all = [...new Map([...open, ...mine].map((report) => [report.id, report])).values()];
    // If the draft is one of them, an earlier try did arrive. Then there's nothing left to choose.
    const similar =
      !place || all.some((report) => report.id === id)
        ? []
        : all
            // Merged reports are part of another report's group; match the group instead. Removed
            // reports were taken down as invalid, so they can't be joined either.
            .filter((r) => r.category === category && !r.mergedInto && r.status !== 'removed')
            .map((report) => ({ report, distance: metresBetween(report, place) }))
            .filter(({ distance }) => distance <= settings.duplicates.radiusMeters)
            .sort(
              (a, b) =>
                Number(b.report.status !== 'resolved') - Number(a.report.status !== 'resolved') ||
                a.distance - b.distance,
            );
    this.#set({ similar });
    return similar;
  }

  /**
   * Files the draft and starts sending its photos. `differentFrom` is the similar report the user saw
   * and said is a different problem (FR-10). After an error the draft is still there, and sending it
   * again doesn't file it twice.
   */
  async send(differentFrom?: string): Promise<{ id: string; asWritten: boolean }> {
    const { id, category, place, ...draft } = this.#state.draft;
    if (!category || !place) throw new Error('The draft isn’t complete.');
    // The API takes 100 characters, and some addresses are longer.
    const [street, area] = [place.street.slice(0, 100), place.area.slice(0, 100)];
    let report: Report;
    try {
      report = await this.#change('/api/reports', {
        id,
        category,
        description: draft.description.trim(),
        danger: draft.danger,
        street,
        area,
        latitude: place.latitude,
        longitude: place.longitude,
        accuracy: place.accuracy,
        differentFrom,
      });
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'ID_TAKEN')) throw error;
      this.editDraft({ id: newReportId() });
      return this.send(differentFrom);
    }
    // It isn't if an earlier try had arrived after all, and the person changed something since.
    const now = this.#state.draft;
    const asWritten =
      now.id !== id ||
      (report.category === now.category &&
        report.description === now.description.trim() &&
        report.danger === now.danger &&
        report.latitude === now.place?.latitude &&
        report.longitude === now.place?.longitude);
    this.#sent(id, report, true);
    return { id: report.id, asWritten };
  }

  /**
   * "Looks the same": counts the person in on a similar report, and sends their photos to it. If that
   * report can't be joined any more, this looks for similar ones again before it throws.
   */
  async join(id: string): Promise<{ id: string }> {
    const draftId = this.#state.draft.id;
    let report: Report;
    try {
      report = await this.#change(`${pathOf(id)}/join`);
    } catch (error) {
      if (error instanceof ApiError && [404, 409].includes(error.status)) {
        const groupId = error.mergedInto;
        await this.#findSimilarOr(groupId).catch(() => {});
        // The API's message says to open the group instead, but it's on the screen now.
        if (groupId && this.#state.similar[0]?.report.id === groupId) {
          const message = 'LGU staff just combined that report with this one.';
          throw new ApiError(error.status, error.code, message, groupId);
        }
      }
      throw error;
    }
    // Only the reporter can set the thumbnail, and can be the one joining: closing the app loses photos
    // that weren't sent yet. The API refuses anyone else's, but their photos still reach the LGU.
    this.#sent(draftId, report, !report.thumbnailUrl);
    return { id: report.id };
  }

  /** Tries again to send photos that couldn't be sent. */
  retryUpload(reportId: string) {
    const job = this.#jobs.get(reportId);
    if (job) this.#upload(reportId, job);
  }

  /** Like findSimilar(), with the group that a report was merged into first, however far it is. */
  async #findSimilarOr(groupId: string | undefined) {
    const { place } = this.#state.draft;
    const similar = await this.findSimilar();
    if (!groupId || !place) return;
    const group =
      similar.find(({ report }) => report.id === groupId)?.report ??
      (await this.#services.request<Report>(pathOf(groupId)));
    if (group.status === 'removed') return;
    this.#set({
      similar: [
        { report: group, distance: metresBetween(group, place) },
        ...similar.filter(({ report }) => report.id !== groupId),
      ],
    });
  }

  async #loadLists(signal?: AbortSignal) {
    const { request } = this.#services;
    const load = (path: string) =>
      request<{ reports: Report[] }>(path, { signal }).then(({ reports }) => reports);
    const [open, mine] = await Promise.all([
      load('/api/reports'),
      // Guests can't file or join reports, so they have none of their own.
      this.#viewer === GUEST ? [] : load('/api/reports/mine'),
    ]);
    return { open, mine };
  }

  /**
   * Saves a change, and shows the report as it is after that. Then loads everything again, also if it
   * failed: the report was often changed by someone else, or the answer was lost.
   */
  async #change(path: string, body?: unknown): Promise<Report> {
    const viewer = this.#viewer;
    try {
      const report = await this.#services.request<Report>(path, { method: 'POST', body });
      if (viewer !== this.#viewer) {
        throw new ApiError(0, 'SIGNED_OUT', 'You were signed out. Sign in and try again.');
      }
      this.#show(report);
      return report;
    } finally {
      if (viewer === this.#viewer) this.refresh();
    }
  }

  #show(report: Report) {
    for (const watcher of this.#watchers) if (watcher.id === report.id) watcher.update(report);
    const { lists } = this.#state;
    if (!lists) return;
    this.#shown = '';
    this.#set({
      lists: {
        open: isOpen(report)
          ? withReport(lists.open, report)
          : lists.open.filter(({ id }) => id !== report.id),
        mine: report.mine ? withReport(lists.mine, report) : lists.mine,
      },
    });
  }

  /** The draft is `report` now, or part of it, except for its photos. */
  #sent(draftId: string, report: Report, makeThumbnail: boolean) {
    const { id, photos } = this.#state.draft;
    // Sent twice at the same time: the first answer did this already.
    if (id !== draftId) return;
    // The duplicate check is on the screen until the report opens, so `similar` stays.
    this.#set({ draft: newDraft() });
    const job = this.#jobs.get(report.id) ?? {
      busy: false,
      queue: [],
      position: 0,
      unsure: false,
      makeThumbnail,
      thumbnailOf: null,
      lost: null,
    };
    job.queue.push(...photos);
    this.#jobs.set(report.id, job);
    this.#upload(report.id, job);
  }

  // shortcut: photos live only in memory, so closing the app before they're sent loses them; keep them
  // on the phone if that turns out to happen.
  async #upload(reportId: string, job: Job) {
    if (job.busy) return;
    job.busy = true;
    this.#setUpload(reportId, { busy: true, error: null, canRetry: false });
    let error: string | null;
    try {
      await this.#sendPhotos(reportId, job);
      error = job.lost;
    } catch (cause) {
      console.warn(`[reports] Could not send the photos for ${reportId}:`, cause);
      error = toApiError(cause).message;
    }
    job.busy = false;
    // Someone else signed in meanwhile.
    if (this.#jobs.get(reportId) !== job) return;
    const canRetry = job.queue.length > 0 || job.thumbnailOf !== null;
    if (!canRetry) this.#jobs.delete(reportId);
    this.#setUpload(reportId, error === null ? null : { busy: false, error, canRetry });
    if (error !== null) this.#services.onUploadFailed(error);
    this.refresh();
  }

  #setUpload(reportId: string, upload: Upload | null) {
    const { [reportId]: _, ...others } = this.#state.uploads;
    this.#set({ uploads: upload ? { ...others, [reportId]: upload } : others });
  }

  /** Sends what's left of the job, one after the other. Throws if trying again can help. */
  async #sendPhotos(reportId: string, job: Job) {
    const { encodePhoto, encodeThumbnail, request } = this.#services;
    const put = async (path: string, body: Uint8Array) => {
      // It would be sent as whoever is signed in now.
      if (this.#viewer !== this.#owner || this.#jobs.get(reportId) !== job) {
        throw new ApiError(0, 'SIGNED_OUT', 'You were signed out before they were sent.');
      }
      const options = { method: 'PUT', body, timeoutMs: PHOTO_TIMEOUT_MS } as const;
      await request(`${pathOf(reportId)}/${path}`, options);
    };

    for (;;) {
      if (job.thumbnailOf) {
        // First, so that lists and the map don't have to wait for the other photos.
        const photo = job.thumbnailOf;
        const file = await encodeThumbnail(photo).catch(() => null);
        if (file) {
          await put('thumbnail', file).catch((error: unknown) => {
            // Refused for good: staff deleted the photo already, or someone else is the reporter.
            if (!isRefusal(error, 403, 404, 409)) throw error;
          });
        }
        job.thumbnailOf = null;
        continue;
      }
      const [photo] = job.queue;
      if (!photo) return;
      if (job.position >= MAX_PHOTOS) {
        job.queue = [];
        job.lost = `You’ve already added ${MAX_PHOTOS} photos to this report.`;
        return;
      }

      const file = await encodePhoto(photo).catch((error: unknown) => {
        console.warn('[reports] Could not read a photo:', error);
        return null;
      });
      if (!file) {
        job.queue.shift();
        job.lost = 'A photo couldn’t be read.';
        continue;
      }
      try {
        await put(`photos/${job.position}`, file);
      } catch (error) {
        if (!isRefusal(error, 409)) {
          if (!isRefusal(error, 400, 401, 403, 404, 413)) job.unsure = true;
          throw error;
        }
        // From an earlier visit to this report, unless it's this photo, whose answer was lost.
        if (!job.unsure) {
          job.position += 1;
          continue;
        }
      }
      if (job.position === 0 && job.makeThumbnail) job.thumbnailOf = photo;
      job.queue.shift();
      job.position += 1;
      job.unsure = false;
    }
  }

  #set(changes: Partial<FeedState>) {
    this.#state = { ...this.#state, ...changes };
    for (const listener of this.#listeners) listener();
  }
}

const pathOf = (id: string) => `/api/reports/${encodeURIComponent(id)}`;

/** Whether the API itself refused it, with one of these. */
const isRefusal = (error: unknown, ...statuses: number[]) =>
  error instanceof ApiError && statuses.includes(error.status);
