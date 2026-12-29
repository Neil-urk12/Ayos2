import { APIError } from 'better-auth/api';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';

import type { Auth, SessionUser } from './auth.ts';
import type { Database } from './db/client.ts';
import { loggable } from './errors.ts';
import { ApiError } from './http.ts';
import type { Jobs } from './jobs.ts';
import { requireUser, sameUser } from './permissions.ts';
import type { Files } from './photos.ts';
import { deviceRoutes } from './routes/devices.ts';
import { duplicateRoutes } from './routes/duplicates.ts';
import { photoFileRoutes, photoRoutes } from './routes/photos.ts';
import { reportRoutes } from './routes/reports.ts';
import { settingsRoutes } from './routes/settings.ts';
import { staffReportRoutes } from './routes/staff-reports.ts';
import { tipRoutes } from './routes/tips.ts';

/** What requests need from outside. Built by src/index.ts, and by the tests. */
export type Services = {
  db: Database;
  auth: Auth;
  webOrigins: string[];
  /** Report photos, in R2. */
  files: Files;
  /** Work to do after answering, on a queue. */
  jobs: Jobs;
};

export type AppEnv<Bindings extends object = object> = {
  Bindings: Bindings;
  Variables: Services & {
    /** The signed-in user, or null for guests, who can only read. */
    user: SessionUser | null;
  };
};

export function createApp<Bindings extends object>(services: (env: Bindings) => Services) {
  const app = new Hono<AppEnv<Bindings>>();

  // New services for every request: a Worker can't reuse one request's connections in another.
  app.use(async (c, next) => {
    const { db, auth, webOrigins, files, jobs } = services(c.env);
    c.set('db', db);
    c.set('auth', auth);
    c.set('webOrigins', webOrigins);
    c.set('files', files);
    c.set('jobs', jobs);
    await next();
  });

  app.use(
    cors({
      origin: (origin, c) => (c.get('webOrigins').includes(origin) ? origin : null),
      // The dashboard signs in with a cookie.
      credentials: true,
    }),
  );

  app.get('/health', (c) => c.json({ ok: true }));

  app.route('/photos', photoFileRoutes);

  app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
    const response = await c.get('auth').handler(c.req.raw);
    // How the app gets its session token. A browser has the token in a cookie that scripts can't
    // read, and would show it to them here. It always sends an Origin with a POST.
    if (c.req.method !== 'POST' || c.req.header('origin')) {
      response.headers.delete('set-auth-token');
    }
    return response;
  });

  // Better Auth checks this for its own routes. Without it, another site could make changes with a
  // signed-in person's cookie. The mobile app sends no Origin, and a browser always does.
  app.use('/api/*', async (c, next) => {
    const origin = c.req.header('origin');
    if (
      origin &&
      !['GET', 'HEAD'].includes(c.req.method) &&
      !c.get('webOrigins').includes(origin)
    ) {
      throw new ApiError(403, 'BAD_ORIGIN', 'This site can’t make changes.');
    }
    await next();
  });

  app.use('/api/*', async (c, next) => {
    const { headers, response: session } = await c
      .get('auth')
      .api.getSession({ headers: c.req.raw.headers, returnHeaders: true })
      .catch((error: unknown) => {
        // The session was deleted while it was being renewed, say by signing out in another tab.
        if (error instanceof APIError && error.statusCode === 401) {
          return { headers: new Headers(), response: null };
        }
        throw error;
      });
    // Reading a session also renews it about once a day. The browser has to get the renewed cookie,
    // or it drops the old one 60 days after sign-in, however active the person is.
    for (const cookie of headers.getSetCookie()) c.header('set-cookie', cookie, { append: true });
    c.set('user', session?.user ?? null);
    await next();
  });

  app.use('/api/*', sameUser);

  app.get('/api/me', requireUser, (c) => {
    const { id, name, email, lgu, role, createdAt } = c.get('user')!;
    return c.json({ id, name, email, lgu, role, createdAt });
  });

  app.route('/api/reports', reportRoutes);
  app.route('/api/reports', photoRoutes);
  app.route('/api/staff/reports', staffReportRoutes);
  app.route('/api/staff/reports', duplicateRoutes);
  app.route('/api/devices', deviceRoutes);
  app.route('/api/settings', settingsRoutes);
  app.route('/api/tips', tipRoutes);

  app.notFound((c) => c.json({ code: 'NOT_FOUND', message: 'Not found.' }, 404));

  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json({ code: error.code, message: error.message, ...error.details }, error.status);
    }
    if (error instanceof HTTPException) {
      return c.json({ code: 'BAD_REQUEST', message: error.message }, error.status);
    }
    console.error(loggable(error));
    return c.json({ code: 'INTERNAL', message: 'Something went wrong. Please try again.' }, 500);
  });

  return app;
}
