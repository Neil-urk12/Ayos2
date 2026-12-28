import { execSync } from 'node:child_process';

import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig, type Plugin } from 'vite';

/**
 * Builds the staff dashboard as part of every build of the API, `cf deploy` included. So what's
 * deployed can't be missing, out of date, or made for the address in a developer's apps/web/.env.
 */
const dashboard: Plugin = {
  name: 'dashboard',
  buildApp: {
    order: 'pre',
    async handler() {
      // An empty address: it calls the API on the address it's served from.
      const env = { ...process.env, PUBLIC_API_URL: '' };
      execSync('pnpm --filter web build', { stdio: 'inherit', env });
    },
  },
};

export default defineConfig(({ command, mode }) => ({
  // Vite copies these files next to the Worker. Not in `pnpm dev`: there the dashboard has a server
  // of its own, `pnpm web`.
  publicDir: command === 'build' ? '../web/build' : false,
  // The AI that compares photos only runs on Cloudflare, which needs a login and is billed. So it's
  // off in `pnpm dev`, where photo checks end as failed, and on in `pnpm dev:ai`.
  plugins: [dashboard, cloudflare({ remoteBindings: mode === 'ai' })],
  // cors: false lets the API answer cross-origin checks itself, as it does once deployed. Vite's own
  // answer doesn't allow cookies, which would stop the dashboard signing in.
  server: { port: 8787, strictPort: true, cors: false },
}));
