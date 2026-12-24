import { sql, type SQL } from 'drizzle-orm';
import {
  blob,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

import {
  analysisStatuses,
  categories,
  confirmationValues,
  duplicateDecisions,
  reportStatuses,
  type ReportStatus,
} from '../domain.ts';
import type { PrioritySettings } from '../settings.ts';
import { user } from './auth-schema.ts';

export * from './auth-schema.ts';

/*
 * Don't rely on the foreign keys below. Turso's docs say they're off by default, and over HTTP each
 * query may get a new connection, so turning them on doesn't last. The local test database does
 * enforce them. Check that a row exists, and delete what hangs off it, in the same transaction.
 */

const timestamp = (name: string) => integer(name, { mode: 'timestamp_ms' });
const createdAt = (name = 'created_at') =>
  timestamp(name)
    .notNull()
    .$defaultFn(() => new Date());

/** `column in ('a', 'b')`, so the database refuses values outside the set too. */
const oneOf = (column: AnySQLiteColumn, values: readonly string[]): SQL =>
  sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(', '))})`;

/**
 * One row per report a resident filed. An issue group is a lead report plus the reports staff
 * merged into it (mergedInto = the lead's id).
 */
export const reports = sqliteTable(
  'reports',
  {
    /** Short, readable id like "AY-7KQ2MXP4"; also what residents and staff see. */
    id: text('id').primaryKey(),
    reporterId: text('reporter_id')
      .notNull()
      .references(() => user.id),
    title: text('title').notNull(),
    category: text('category', { enum: categories }).notNull(),
    description: text('description').notNull(),
    danger: integer('danger', { mode: 'boolean' }).notNull(),
    street: text('street').notNull(),
    area: text('area').notNull(),
    latitude: real('latitude').notNull(),
    longitude: real('longitude').notNull(),
    /** GPS accuracy in metres; 0 when the resident pinned the spot on the map (FR-04). */
    accuracy: real('accuracy').notNull(),
    /** R2 key of a small copy of the reporter's first photo, for lists and the map. */
    thumbnailKey: text('thumbnail_key'),
    /** The similar report the resident saw and said is a different problem (FR-10). */
    differentFrom: text('different_from').references((): AnySQLiteColumn => reports.id, {
      onDelete: 'set null',
    }),

    status: text('status', { enum: reportStatuses }).notNull().default('received'),
    statusNote: text('status_note'),
    assignedTo: text('assigned_to'),
    /** 1–5, set by staff; null until they do. */
    severity: integer('severity'),
    verifiedAt: timestamp('verified_at'),
    resolvedAt: timestamp('resolved_at'),
    /** Marked resolved, and the reporter hasn't said yet whether it really is fixed. */
    awaitingConfirmation: integer('awaiting_confirmation', { mode: 'boolean' })
      .notNull()
      .default(false),

    /** Everyone behind this report; on a group's lead, that includes the merged reports. */
    reportCount: integer('report_count').notNull().default(1),
    confirmStillThere: integer('confirm_still_there').notNull().default(0),
    confirmFixed: integer('confirm_fixed').notNull().default(0),
    /** confirmFixed when staff last reviewed the "Looks fixed" answers; newer ones flag it. */
    fixReviewedCount: integer('fix_reviewed_count').notNull().default(0),

    mergedInto: text('merged_into').references((): AnySQLiteColumn => reports.id),
    mergeScore: real('merge_score'),
    mergedBy: text('merged_by').references(() => user.id),
    mergedAt: timestamp('merged_at'),
    /**
     * The report's own values before the merge copied the group's over them; for unmerge. Don't copy
     * verifiedAt itself: it's when this report was verified, which the time-to-verify figure uses.
     */
    preMerge: text('pre_merge', { mode: 'json' }).$type<{
      status: ReportStatus;
      statusNote: string | null;
      verifiedAt: number | null;
      assignedTo: string | null;
    }>(),
    /** Status and note from before staff removed it; put back on restore. */
    preRemoval: text('pre_removal', { mode: 'json' }).$type<{
      status: ReportStatus;
      statusNote: string | null;
    }>(),
    removedBy: text('removed_by').references(() => user.id),
    /** A fixed group this report was flagged as a recurrence of. */
    recurrenceOf: text('recurrence_of').references((): AnySQLiteColumn => reports.id, {
      onDelete: 'set null',
    }),

    /** The photo check (FR-15); null until the first photo is uploaded. */
    analysisStatus: text('analysis_status', { enum: analysisStatuses }),
    analysisError: text('analysis_error'),
    analysisUpdatedAt: timestamp('analysis_updated_at'),
    analysisCheckedBy: text('analysis_checked_by').references(() => user.id),

    createdAt: createdAt(),
    updatedAt: timestamp('updated_at')
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    // For the list of open reports, which the apps poll: Turso bills by rows read.
    index('reports_status_merged_into').on(t.status, t.mergedInto),
    index('reports_category_created_at').on(t.category, t.createdAt),
    index('reports_merged_into').on(t.mergedInto),
    check('reports_category', oneOf(t.category, categories)),
    check('reports_status', oneOf(t.status, reportStatuses)),
    check('reports_analysis_status', oneOf(t.analysisStatus, analysisStatuses)),
    check('reports_severity', sql`${t.severity} between 1 and 5`),
    check('reports_latitude', sql`${t.latitude} between -90 and 90`),
    check('reports_longitude', sql`${t.longitude} between -180 and 180`),
    check('reports_report_count', sql`${t.reportCount} >= 1`),
    check('reports_not_merged_into_itself', sql`${t.mergedInto} <> ${t.id}`),
  ],
);

const reportId = () =>
  text('report_id')
    .notNull()
    .references(() => reports.id, { onDelete: 'cascade' });
const groupId = () =>
  text('group_id')
    .notNull()
    .references(() => reports.id, { onDelete: 'cascade' });
const userId = () =>
  text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' });

/** Everyone who filed or joined a report. The key is what counts each person once. */
export const supporters = sqliteTable(
  'supporters',
  {
    reportId: reportId(),
    userId: userId(),
    /** They joined from the duplicate check's "looks the same" (FR-10). */
    saidSame: integer('said_same', { mode: 'boolean' }).notNull().default(false),
    joinedAt: createdAt('joined_at'),
  },
  (t) => [
    primaryKey({ columns: [t.reportId, t.userId] }),
    index('supporters_user_id').on(t.userId),
  ],
);

/** One "still there" / "fixed" answer per resident per issue group (FR-11). */
export const confirmations = sqliteTable(
  'confirmations',
  {
    reportId: reportId(),
    userId: userId(),
    value: text('value', { enum: confirmationValues }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.reportId, t.userId] }),
    check('confirmations_value', oneOf(t.value, confirmationValues)),
  ],
);

/** Report photos. The files are in R2; up to 3 per person per report. */
export const photos = sqliteTable(
  'photos',
  {
    id: text('id').primaryKey(),
    reportId: reportId(),
    userId: userId(),
    /** 0–2, the photo's place among this person's photos. */
    position: integer('position').notNull(),
    /** R2 key. Random, because photos are served without signing in. */
    key: text('key').notNull().unique(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('photos_report_user_position').on(t.reportId, t.userId, t.position),
    check('photos_position', sql`${t.position} between 0 and 2`),
  ],
);

/** The embedding of each report's first photo, as little-endian float32s. */
export const embeddings = sqliteTable('embeddings', {
  reportId: reportId().primaryKey(),
  vector: blob('vector', { mode: 'buffer' }).notNull(),
  /** Vectors from different models can't be compared. */
  model: text('model').notNull(),
  createdAt: createdAt(),
});

/**
 * How alike (0–1) the first photos of two reports are. Every pair is saved both ways round, so that
 * looking up either report finds it. A report's score for a group is its best one with any report
 * in it, worked out when read: groups change when staff merge and unmerge, but a pair's score
 * doesn't.
 */
export const imageScores = sqliteTable(
  'image_scores',
  {
    reportId: reportId(),
    otherId: text('other_id')
      .notNull()
      .references(() => reports.id, { onDelete: 'cascade' }),
    score: real('score').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.reportId, t.otherId] }),
    // For deleting a photo's scores.
    index('image_scores_other_id').on(t.otherId),
  ],
);

/** Groups staff said a report is not a duplicate of, so they aren't suggested again. */
export const notDuplicateOf = sqliteTable(
  'not_duplicate_of',
  { reportId: reportId(), groupId: groupId() },
  (t) => [primaryKey({ columns: [t.reportId, t.groupId] })],
);

/**
 * Each staff decision on a suggested match, with its evidence, for the duplicate evaluation. The
 * ids are deliberately not foreign keys: decisions are kept after a report is deleted.
 */
export const duplicateSuggestions = sqliteTable(
  'duplicate_suggestions',
  {
    reportId: text('report_id').notNull(),
    groupId: text('group_id').notNull(),
    decision: text('decision', { enum: duplicateDecisions }).notNull(),
    /** The merge was undone later, so the match turned out wrong. */
    unmerged: integer('unmerged', { mode: 'boolean' }).notNull().default(false),
    imageSimilarity: real('image_similarity'),
    distanceMetres: real('distance_metres'),
    timeGapDays: integer('time_gap_days'),
    combinedScore: real('combined_score'),
    reviewedBy: text('reviewed_by')
      .notNull()
      .references(() => user.id),
    reviewedAt: createdAt('reviewed_at'),
  },
  (t) => [
    primaryKey({ columns: [t.reportId, t.groupId] }),
    check('duplicate_suggestions_decision', oneOf(t.decision, duplicateDecisions)),
  ],
);

/** Expo push tokens. Keyed by token, so a phone only ever notifies who last signed in on it. */
export const pushTokens = sqliteTable(
  'push_tokens',
  { token: text('token').primaryKey(), userId: userId(), createdAt: createdAt() },
  (t) => [index('push_tokens_user_id').on(t.userId)],
);

/** Road safety tips. `audience` is a Safety tips tab in the app, or 'all' for every tab. */
export const tips = sqliteTable('tips', {
  id: text('id').primaryKey(),
  audience: text('audience').notNull(),
  order: integer('order').notNull(),
  icon: text('icon').notNull(),
  category: text('category').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  updatedAt: timestamp('updated_at')
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date()),
});

/** Settings by name. 'priority' holds the weights and thresholds in src/settings.ts. */
export const settings = sqliteTable('settings', {
  key: text('key', { enum: ['priority'] }).primaryKey(),
  value: text('value', { mode: 'json' }).$type<PrioritySettings>().notNull(),
  updatedBy: text('updated_by').references(() => user.id),
  updatedAt: timestamp('updated_at')
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date()),
});
