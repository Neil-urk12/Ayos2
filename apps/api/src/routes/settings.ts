import { eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';

import type { AppEnv } from '../app.ts';
import { settings } from '../db/schema.ts';
import { ApiError, jsonBody } from '../http.ts';
import { requireAdmin } from '../permissions.ts';
import { loadSettings, prioritySettings } from '../settings.ts';

const change = prioritySettings.extend({
  /** As it was when the settings were loaded, so nobody undoes a colleague's change unseen. */
  updatedAt: z.iso
    .datetime()
    .transform((time) => new Date(time))
    .nullable(),
});

export const settingsRoutes = new Hono<AppEnv>()
  /** Open to everyone: the app uses the duplicate radius, and they're only weights and limits. */
  .get('/', async (c) => c.json(await loadSettings(c.get('db'))))

  /** Replaces the settings, unless they were saved again since the caller loaded them. */
  .put('/', requireAdmin, jsonBody(change), async (c) => {
    const { updatedAt: loadedAt, ...value } = c.req.valid('json');
    const saved = {
      value,
      updatedBy: c.get('user')!.id,
      // Always later than the last one, or a save in the same millisecond would go unnoticed.
      updatedAt: new Date(Math.max(Date.now(), (loadedAt?.getTime() ?? 0) + 1)),
    };
    // One statement, so two admins who save at once can't both pass the check.
    const rows = await c
      .get('db')
      .insert(settings)
      .values({ key: 'priority', ...saved })
      .onConflictDoUpdate({
        target: settings.key,
        set: saved,
        setWhere: loadedAt ? eq(settings.updatedAt, loadedAt) : sql`false`,
      })
      .returning({ key: settings.key });
    if (rows.length === 0) {
      throw new ApiError(
        409,
        'CHANGED',
        'The settings were changed meanwhile. Check the new ones, then save again.',
      );
    }
    return c.json({ ...value, updatedAt: saved.updatedAt });
  });
