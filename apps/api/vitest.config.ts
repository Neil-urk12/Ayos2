import { defineConfig } from 'vitest/config';

// Tests run the Hono app in Node against a real libSQL file database, so they need no Cloudflare
// or Turso account. Kept apart from vite.config.ts, whose plugin would start the Workers runtime.
export default defineConfig({ test: { include: ['test/**/*.test.ts'] } });
