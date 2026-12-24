import { eq, or } from 'drizzle-orm';

import { reports } from './db/schema.ts';
import { ApiError } from './http.ts';

/** An issue group: a lead report plus the reports staff merged into it. `id` is the lead's. */
export const inGroup = (id: string) => or(eq(reports.id, id), eq(reports.mergedInto, id));

/** Returns the report found for `id`. Refuses a missing one, and one merged into another. */
export function requireLead<Report extends { mergedInto: string | null }>(
  report: Report | undefined,
  id: string,
): Report {
  if (!report) throw new ApiError(404, 'NOT_FOUND', 'That report no longer exists.');
  const { mergedInto } = report;
  if (mergedInto) {
    throw new ApiError(409, 'MERGED', `${id} was merged into ${mergedInto}.`, { mergedInto });
  }
  return report;
}
