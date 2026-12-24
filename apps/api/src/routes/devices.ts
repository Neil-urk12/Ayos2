import { and, desc, eq, ne, notInArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';

import type { AppEnv } from '../app.ts';
import { pushTokens } from '../db/schema.ts';
import { jsonBody } from '../http.ts';
import { requireUser } from '../permissions.ts';

/** The oldest are dropped after this many, since a phone that's no longer used may never say so. */
const MAX_PHONES = 10;

/** In the body, not the URL, because URLs end up in logs. */
const device = z.strictObject({
  token: z
    .string()
    .regex(/^Expo(nent)?PushToken\[[\w-]{1,100}\]$/, 'That isn’t an Expo push token.'),
});

/** The phones that get someone's notifications. The app adds its own whenever it starts. */
export const deviceRoutes = new Hono<AppEnv>()
  .use(requireUser)

  /** Takes the phone over from whoever used it before: only the phone itself knows its token. */
  .put('/', jsonBody(device), async (c) => {
    const db = c.get('db');
    const { token } = c.req.valid('json');
    const userId = c.get('user')!.id;
    const now = { userId, createdAt: new Date() };
    const added = await db
      .insert(pushTokens)
      .values({ token, ...now })
      .onConflictDoUpdate({
        target: pushTokens.token,
        set: now,
        setWhere: ne(pushTokens.userId, userId),
      })
      .returning({ token: pushTokens.token });
    if (added.length > 0) {
      const mine = eq(pushTokens.userId, userId);
      const newest = db
        .select({ token: pushTokens.token })
        .from(pushTokens)
        .where(mine)
        .orderBy(desc(pushTokens.createdAt))
        .limit(MAX_PHONES);
      await db.delete(pushTokens).where(and(mine, notInArray(pushTokens.token, newest)));
    }
    return c.body(null, 204);
  })

  /** Call before signing out, while the session still works. Leaves someone else's phone alone. */
  .delete('/', jsonBody(device), async (c) => {
    const { token } = c.req.valid('json');
    await c
      .get('db')
      .delete(pushTokens)
      .where(and(eq(pushTokens.token, token), eq(pushTokens.userId, c.get('user')!.id)));
    return c.body(null, 204);
  });
