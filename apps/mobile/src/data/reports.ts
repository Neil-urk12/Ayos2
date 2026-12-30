import type { LatLng, Place } from '../lib/location';

export type Category = 'road' | 'drainage' | 'streetlight' | 'sidewalk';
/** 'removed': staff took it down as invalid; hidden from the map and list, shown only to its reporters. */
export type ReportStatus = 'received' | 'verified' | 'in_progress' | 'resolved' | 'removed';

/** A report as the API sends it. Times are text like "2026-11-27T01:43:00.000Z". */
export type Report = LatLng & {
  id: string;
  title: string;
  category: Category;
  description: string;
  danger: boolean;
  street: string;
  area: string;
  /** Small copy of the reporter's first photo, once it's there. */
  thumbnailUrl: string | null;
  status: ReportStatus;
  statusNote: string | null;
  assignedTo: string | null;
  verifiedAt: string | null;
  resolvedAt: string | null;
  /** Resolved by the LGU but the people who reported it have not confirmed the fix yet. */
  awaitingConfirmation: boolean;
  /** Everyone who reported this issue, the user included when `mine` is true. */
  reportCount: number;
  /** How many residents said it's still there / fixed (FR-11), counted on the group's lead. */
  confirmStillThere: number;
  confirmFixed: number;
  /** Set by LGU staff when they merge this report into another report's group. */
  mergedInto: string | null;
  createdAt: string;
  /** Whether the user filed or joined it. */
  mine: boolean;
};

/** A resident's answer to "Is it still there?" (FR-11). */
export type Confirmation = 'still_there' | 'fixed';

/** What opening a report adds. */
export type ReportDetail = Report & {
  photos: { id: string; url: string }[];
  myAnswer: Confirmation | null;
};

/** New report, as far as it's filled in. */
export type Draft = {
  /** The report's id. It stays the same when it's sent again, so the API doesn't file it twice. */
  id: string;
  photos: DraftPhoto[];
  category: Category | null;
  description: string;
  danger: boolean;
  /** Where the problem is: the GPS fix, or the spot the user pinned (FR-04). */
  place: Place | null;
};

/** A photo picked on the device, not uploaded yet. */
export type DraftPhoto = {
  uri: string;
  width?: number;
  height?: number;
  /** Time it was added, e.g. "9:41 AM". */
  takenAt: string;
};

const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Short, readable report ids like "AY-7KQ2MXP4". The API accepts no others. */
export function newReportId() {
  let suffix = '';
  // 8 characters: with 6, two of the first 10,000 reports share an id about 5% of the time.
  for (let i = 0; i < 8; i++) {
    suffix += ID_ALPHABET[Math.floor(Math.random() * ID_ALPHABET.length)];
  }
  return `AY-${suffix}`;
}

export const newDraft = (): Draft => ({
  id: newReportId(),
  photos: [],
  category: null,
  description: '',
  danger: false,
  place: null,
});

/** Whether anything would be lost with it. The location doesn't count: it's filled in by itself. */
export const isStarted = ({ photos, category, description, danger }: Draft) =>
  photos.length > 0 || category !== null || description.trim() !== '' || danger;

export const categoryLabels: Record<Category, string> = {
  road: 'Road damage',
  drainage: 'Drainage',
  streetlight: 'Streetlight',
  sidewalk: 'Sidewalk',
};

export const categoryOrder: Category[] = ['road', 'drainage', 'streetlight', 'sidewalk'];

export const statusLabels: Record<ReportStatus, string> = {
  received: 'Received',
  verified: 'Verified',
  in_progress: 'In progress',
  resolved: 'Resolved',
  removed: 'Removed',
};

/** Metres between two GPS positions (haversine), the same as the API and the dashboard. */
export function metresBetween(a: LatLng, b: LatLng) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/**
 * What the report's screen asks. "LGU marked this fixed. Is it?" is only for the people who reported
 * it, and the first answer counts for all of them. After that there's nothing left to ask them.
 */
export function questionFor({ status, mine, awaitingConfirmation }: Report) {
  // A removed report isn't a live issue, so there's nothing to confirm.
  if (status === 'removed') return null;
  if (status === 'resolved' && mine) return awaitingConfirmation ? 'fixed' : null;
  return 'still_there';
}

/** The note the API leaves when a resident reopens a report: REOPEN_NOTE in apps/api/src/domain.ts. */
export const REOPEN_NOTE = 'Reopened after you said it is still broken';

/** The latest update from the LGU, or why the report is open again. */
export function noteFor({ status, statusNote }: Report) {
  // The reason for a removal is in the report's progress.
  if (!statusNote || status === 'removed') return null;
  if (statusNote !== REOPEN_NOTE) return { title: 'Update from the LGU', text: statusNote };
  // It says "you" to everyone, and stays until staff post an update, even once it's fixed again.
  return status === 'in_progress'
    ? { title: 'Reopened', text: 'Someone who reported this said it’s still broken.' }
    : null;
}

/** What the people who reported it answered to "LGU marked this fixed. Is it?", or null if nobody did. */
export function fixAnswer({ status, statusNote, awaitingConfirmation }: Report) {
  if (status === 'resolved') return awaitingConfirmation ? null : true;
  // Staff can open it again too, but they don't write this note.
  return status === 'in_progress' && statusNote === REOPEN_NOTE ? false : null;
}

export function othersCount(report: Report) {
  return report.mine ? report.reportCount - 1 : report.reportCount;
}

export function formatDistance(metres: number) {
  if (metres < 1000) return `${Math.round(metres)} m`;
  const km = metres / 1000;
  return `${Number.isInteger(km) ? km : km.toFixed(1)} km`;
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDay(date: Date) {
  return `${months[date.getMonth()]} ${date.getDate()}`;
}

export function formatTime(date: Date) {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours % 12 || 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** "Nov 15, 9:43 AM" */
export function formatDayTime(date: Date) {
  return `${formatDay(date)}, ${formatTime(date)}`;
}

/** "just now", "3 hours ago", "yesterday", "5 days ago", "2 weeks ago", ... */
export function formatAgo(date: Date, now = new Date()) {
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes === 1 ? 'a minute ago' : `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? 'an hour ago' : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return weeks === 1 ? 'a week ago' : `${weeks} weeks ago`;
  return formatDay(date);
}
