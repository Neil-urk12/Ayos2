/** Fixed value sets shared by the database schema and the API. */

/** Residents sign up as 'resident'; LGU accounts are promoted with `pnpm set-role`. */
export const userRoles = ['resident', 'staff', 'admin'] as const;
export type UserRole = (typeof userRoles)[number];

export const categories = ['road', 'drainage', 'streetlight', 'sidewalk'] as const;
export type Category = (typeof categories)[number];
export const categoryLabels: Record<Category, string> = {
  road: 'Road damage',
  drainage: 'Drainage',
  streetlight: 'Streetlight',
  sidewalk: 'Sidewalk',
};

/** 'removed': staff took it down as invalid; hidden from everyone but its reporters. */
export const reportStatuses = [
  'received',
  'verified',
  'in_progress',
  'resolved',
  'removed',
] as const;
export type ReportStatus = (typeof reportStatuses)[number];
export const statusLabels: Record<ReportStatus, string> = {
  received: 'Received',
  verified: 'Verified',
  in_progress: 'In progress',
  resolved: 'Resolved',
  removed: 'Removed',
};
/** Still being worked on: what the map and the queue show. */
export const openStatuses = ['received', 'verified', 'in_progress'] as const;

/** The status note when a resident says a "fixed" problem isn't. Not an update from the LGU. */
export const REOPEN_NOTE = 'Reopened after you said it is still broken';

/** A resident's answer to "Is it still there?" (FR-11). */
export const confirmationValues = ['still_there', 'fixed'] as const;

/** How a report's photo check went; 'checked' once staff looked at the photo by eye. */
export const analysisStatuses = ['pending', 'done', 'failed', 'checked'] as const;

/** A photo check still pending after this long has timed out, and staff check the photo instead. */
export const ANALYSIS_TIMEOUT_MS = 5 * 60 * 1000;

/** What staff decided about a suggested duplicate. */
export const duplicateDecisions = ['confirmed', 'rejected', 'recurrence'] as const;

/** Who a safety tip is for: a tab in the app, or 'all' for every tab. */
export const tipAudiences = ['motorists', 'cyclists', 'pedestrians', 'all'] as const;

/** Pictures the app can draw next to a tip. It shows a shield for any other. */
export const tipIcons = ['shield', 'alert', 'bulb', 'camera', 'droplet', 'pin'] as const;
