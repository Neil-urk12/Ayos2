import { bindings, defineConfig } from 'cf/config';

import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig(({ mode }) => ({
  worker: {
    name: 'ayos-api',
    entrypoint,
    compatibilityDate: '2026-12-17',
    observability: { enabled: true, logs: { enabled: true } },
    // Values come from .env locally and from the Worker's secrets once deployed (see .env.example).
    // The URLs aren't sensitive; they're here because they differ in every environment.
    env: {
      TURSO_DATABASE_URL: bindings.secret(),
      TURSO_AUTH_TOKEN: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
      BETTER_AUTH_URL: bindings.secret(),
      WEB_ORIGINS: bindings.secret(),
      // Prints password reset links to the console until email is set up. Never in production:
      // anyone who can read the logs could take over an account.
      LOG_RESET_LINKS: bindings.text(mode === 'development' ? 'true' : 'false'),
    },
  },
}));
