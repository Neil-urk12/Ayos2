import { eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from './db/client.ts';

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
    /** How distance and time gap make up the combined score; must sum to 1. */
    distanceWeight: 0.6,
    timeWeight: 0.4,
    /** Weight of photo similarity, when the photos have been compared. */
    imageWeight: 0.4,
  },
};

export type PrioritySettings = typeof DEFAULT_PRIORITY_SETTINGS;
type Weights = PrioritySettings['weights'];
type Duplicates = PrioritySettings['duplicates'];

const between = (min: number, max: number) => {
  const message = `Enter a number from ${min} to ${max}.`;
  return z.number(message).min(min, message).max(max, message);
};
const share = between(0, 1);

// The same ranges as the dashboard's Priority weights page. A radius or window of 0 would divide by
// zero in its duplicate matching.
const weightFields = { severity: share, safety: share, age: share, reports: share };
const criticalThreshold = between(50, 100);
const duplicateFields = {
  radiusMeters: between(10, 200),
  windowDays: between(7, 90),
  threshold: between(0.5, 0.99),
  distanceWeight: share,
  timeWeight: share,
  imageWeight: share,
};

/** To two decimals, as the dashboard shows the total. */
const weightsAddUp = ({ severity, safety, age, reports }: Weights) =>
  (severity + safety + age + reports).toFixed(2) === '1.00';

/** Exactly, but for rounding: above 1, the best matches would score more than 1. */
const closenessAddsUp = ({ distanceWeight, timeWeight }: Duplicates) =>
  Math.abs(distanceWeight + timeWeight - 1) < 1e-9;

/** Settings an admin may save: every field, since most only make sense together. */
export const prioritySettings = z.strictObject({
  weights: z
    .strictObject(weightFields)
    .refine(weightsAddUp, 'The four priority weights must add up to 1.'),
  criticalThreshold,
  duplicates: z
    .strictObject(duplicateFields)
    .refine(closenessAddsUp, 'The distance and time weights must add up to 1.'),
});

/** The saved numbers, with the default for each that is missing or out of range. */
function orDefaults<T extends Record<string, number>>(
  fields: Record<keyof T, z.ZodNumber>,
  defaults: T,
  saved: unknown,
) {
  const given = (saved ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(defaults).map(([name, value]) => {
      const result = fields[name].safeParse(given[name]);
      return [name, result.success ? result.data : value];
    }),
  ) as T;
}

/**
 * The settings to use, whatever JSON is in the database. Everything that reads them goes through
 * here. Weights that don't add up are replaced together.
 */
export function usableSettings(saved: unknown): PrioritySettings {
  const defaults = DEFAULT_PRIORITY_SETTINGS;
  const given = (saved ?? {}) as Record<string, unknown>;
  const weights = orDefaults<Weights>(weightFields, defaults.weights, given.weights);
  const duplicates = orDefaults<Duplicates>(duplicateFields, defaults.duplicates, given.duplicates);
  const { distanceWeight, timeWeight } = defaults.duplicates;
  return {
    weights: weightsAddUp(weights) ? weights : defaults.weights,
    ...orDefaults({ criticalThreshold }, { criticalThreshold: defaults.criticalThreshold }, given),
    duplicates: closenessAddsUp(duplicates)
      ? duplicates
      : { ...duplicates, distanceWeight, timeWeight },
  };
}

/** The settings, and when they were last saved: null if they never were. */
export async function loadSettings(db: Database) {
  const saved = await db.query.settings.findFirst({ where: (t) => eq(t.key, 'priority') });
  return { ...usableSettings(saved?.value), updatedAt: saved?.updatedAt ?? null };
}
