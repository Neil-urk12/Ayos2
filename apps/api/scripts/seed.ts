// Fills a fresh database with the starting data the apps read: the road safety tips from
// apps/mobile/src/data/default-tips.json, and the default priority weights and thresholds.
// Existing data is left alone, so it's safe to run again.
//
// Usage, from apps/api: pnpm seed
import { createDatabase } from '../src/db/client.ts';
import { seed } from '../src/db/seed.ts';
import { databaseEnv } from './env.ts';

const { tipsAdded, settingsAdded } = await seed(createDatabase(databaseEnv()));
console.log(tipsAdded ? `Added ${tipsAdded} tips.` : 'There are tips already; left unchanged.');
console.log(
  settingsAdded
    ? 'Added the default priority settings.'
    : 'There are priority settings already; left unchanged.',
);
