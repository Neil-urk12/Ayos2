import { bindings, defineConfig, triggers } from 'cf/config';

import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };
import type { Job } from './src/jobs.ts';

export default defineConfig(({ mode }) => ({
  worker: {
    name: 'ayos',
    entrypoint,
    compatibilityDate: '2026-12-17',
    // Otherwise every version stays open to anyone at an address of its own, so an old one, bugs
    // included, could still change the data.
    previewUrls: false,
    // The staff dashboard, built and added by vite.config.ts. Its files are served without running
    // the Worker, which gets every other request, and always gets the API's.
    assets: { runWorkerFirst: ['/api/*', '/photos/*', '/health'] },
    // Photo checks give up sooner, in src/jobs.ts. This many retries is for deleting files.
    triggers: [
      triggers.queue({ name: 'ayos-jobs', maxBatchTimeout: 1, maxRetries: 10 }),
      // Retries for almost 3 hours, in case Expo is down.
      triggers.queue({ name: 'ayos-notifications', maxBatchTimeout: 1, maxRetries: 10 }),
    ],
    observability: { enabled: true, logs: { enabled: true } },
    // Values come from .env locally and from the Worker's secrets once deployed (see .env.example).
    // The URLs aren't sensitive; they're here because they differ in every environment.
    env: {
      TURSO_DATABASE_URL: bindings.secret(),
      TURSO_AUTH_TOKEN: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
      BETTER_AUTH_URL: bindings.secret(),
      // Not for production: the first deploy fails if a secret that's listed here is missing.
      WEB_ORIGINS: mode !== 'production' && bindings.secret(),
      // Prints password reset links to the console until email is set up. Never in production:
      // anyone who can read the logs could take over an account.
      LOG_RESET_LINKS: bindings.text(mode === 'development' || mode === 'ai' ? 'true' : 'false'),
      // Report photos. Keep the bucket private: GET /photos/:key serves them, always as a JPEG.
      PHOTOS: bindings.r2({ name: 'ayos-photos' }),
      JOBS: bindings.queue<Job>({ name: 'ayos-jobs' }),
      NOTIFICATIONS: bindings.queue<Job>({ name: 'ayos-notifications' }),
      ASSETS: bindings.assets(),
      // Only needed if the Expo project requires it for sending notifications. So production doesn't
      // list it either, but gets it if it's in .env.production.
      EXPO_ACCESS_TOKEN: mode !== 'production' && bindings.secret(),
      // Compares photos. It only runs on Cloudflare: see vite.config.ts.
      AI: bindings.ai({ dev: { remote: true } }),
    },
  },
}));
