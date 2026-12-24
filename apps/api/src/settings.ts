import { z } from 'zod';

/**
 * Priority weights and duplicate thresholds, until an admin changes them. Placeholders until
 * agreed with the LGU. Same values as DEFAULT_SETTINGS in apps/web/src/lib/state/settings.svelte.ts.
 */
export const DEFAULT_PRIORITY_SETTINGS = {
  weights: { severity: 0.35, safety: 0.3, age: 0.15, reports: 0.2 },
  /** Priority score at or above which an issue counts as critical. */
  criticalThreshold: 80,
  duplicates: {
    /** Reports further apart than this are never suggested. */
    radiusMeters: 30,
    /** Reports further apart in time than this are never suggested. */
    windowDays: 30,
    /** Combined score at or above which a match is suggested. */
    threshold: 0.75,
    /** How distance and time gap make up the combined score; should sum to 1. */
    distanceWeight: 0.6,
    timeWeight: 0.4,
    /** Weight of photo similarity, when the photos have been compared. */
    imageWeight: 0.4,
  },
};

/** What the photo check needs, with the default for anything missing or invalid. */
export function duplicateLimits(saved: unknown) {
  const { radiusMeters, windowDays } = DEFAULT_PRIORITY_SETTINGS.duplicates;
  const limits = z.object({
    radiusMeters: z.number().catch(radiusMeters),
    windowDays: z.number().catch(windowDays),
  });
  return z
    .object({ duplicates: limits })
    .catch({ duplicates: { radiusMeters, windowDays } })
    .parse(saved).duplicates;
}

export type PrioritySettings = typeof DEFAULT_PRIORITY_SETTINGS;
