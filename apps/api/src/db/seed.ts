import defaultTips from '../../../mobile/src/data/default-tips.json' with { type: 'json' };
import { DEFAULT_PRIORITY_SETTINGS } from '../settings.ts';
import type { Database } from './client.ts';
import { settings, tips } from './schema.ts';

/** Adds the default tips and settings where there are none. */
export async function seed(db: Database) {
  return db.transaction(async (tx) => {
    // Only into an empty table: otherwise tips an admin deleted would come back.
    const hasTips = (await tx.select({ id: tips.id }).from(tips).limit(1)).length > 0;
    if (!hasTips) await tx.insert(tips).values(defaultTips);
    const added = await tx
      .insert(settings)
      .values({ key: 'priority', value: DEFAULT_PRIORITY_SETTINGS })
      .onConflictDoNothing()
      .returning({ key: settings.key });
    return { tipsAdded: hasTips ? 0 : defaultTips.length, settingsAdded: added.length > 0 };
  });
}
