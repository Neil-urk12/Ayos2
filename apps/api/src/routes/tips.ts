import { asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';

import type { AppEnv } from '../app.ts';
import { tips } from '../db/schema.ts';
import { tipAudiences, tipIcons } from '../domain.ts';
import { ApiError, jsonBody } from '../http.ts';
import { requireAdmin } from '../permissions.ts';

/** What the app shows. */
const columns = {
  id: tips.id,
  audience: tips.audience,
  order: tips.order,
  icon: tips.icon,
  category: tips.category,
  title: tips.title,
  body: tips.body,
};

const text = (label: string, max: number) =>
  z
    .string(`Enter the ${label}.`)
    .trim()
    .min(1, `Enter the ${label}.`)
    .max(max, `Use at most ${max} characters for the ${label}.`);

const newTip = z.strictObject({
  audience: z.enum(tipAudiences),
  /** Position in its tab, lowest first. */
  order: z.int().min(0),
  icon: z.enum(tipIcons),
  // The lengths fit the cards in the app.
  category: text('category', 40),
  title: text('title', 120),
  body: text('tip text', 600),
});

const tipEdit = newTip
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, 'Nothing to change.');

const gone = () => new ApiError(404, 'NOT_FOUND', 'That tip no longer exists.');

export const tipRoutes = new Hono<AppEnv>()
  /** By position; the app picks out each tab's own. If there are none, it shows its built-in tips. */
  .get('/', async (c) => {
    const all = await c.get('db').select(columns).from(tips).orderBy(asc(tips.order), asc(tips.id));
    return c.json({ tips: all });
  })

  .post('/', requireAdmin, jsonBody(newTip), async (c) => {
    const [tip] = await c
      .get('db')
      .insert(tips)
      .values({ id: crypto.randomUUID(), ...c.req.valid('json') })
      .returning(columns);
    return c.json(tip, 201);
  })

  /** Only changes the fields it's sent, so two admins can edit different ones at once. */
  .patch('/:id', requireAdmin, jsonBody(tipEdit), async (c) => {
    const [tip] = await c
      .get('db')
      .update(tips)
      .set(c.req.valid('json'))
      .where(eq(tips.id, c.req.param('id')))
      .returning(columns);
    if (!tip) throw gone();
    return c.json(tip);
  })

  .delete('/:id', requireAdmin, async (c) => {
    const deleted = await c
      .get('db')
      .delete(tips)
      .where(eq(tips.id, c.req.param('id')))
      .returning({ id: tips.id });
    if (deleted.length === 0) throw gone();
    return c.body(null, 204);
  });
