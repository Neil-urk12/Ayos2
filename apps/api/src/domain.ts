/** Fixed value sets shared by the database schema and the API. */

/** Residents sign up as 'resident'; LGU accounts are promoted with `pnpm set-role`. */
export const userRoles = ['resident', 'staff', 'admin'] as const;
export type UserRole = (typeof userRoles)[number];

export const categories = ['road', 'drainage', 'streetlight', 'sidewalk'] as const;
export type Category = (typeof categories)[number];

/** 'removed': staff took it down as invalid; hidden from everyone but its reporters. */
export const reportStatuses = [
  'received',
  'verified',
  'in_progress',
  'resolved',
  'removed',
] as const;
export type ReportStatus = (typeof reportStatuses)[number];

/** A resident's answer to "Is it still there?" (FR-11). */
export const confirmationValues = ['still_there', 'fixed'] as const;

/** How a report's photo check went; 'checked' once staff looked at the photo by eye. */
export const analysisStatuses = ['pending', 'done', 'failed', 'checked'] as const;

/** What staff decided about a suggested duplicate. */
export const duplicateDecisions = ['confirmed', 'rejected', 'recurrence'] as const;
