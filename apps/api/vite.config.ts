import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  // The AI that compares photos only runs on Cloudflare, which needs a login and is billed. So it's
  // off in `pnpm dev`, where photo checks end as failed, and on in `pnpm dev:ai`.
  plugins: [cloudflare({ remoteBindings: mode === 'ai' })],
  // cors: false lets the API answer cross-origin checks itself, as it does once deployed. Vite's own
  // answer doesn't allow cookies, which would stop the dashboard signing in.
  server: { port: 8787, strictPort: true, cors: false },
}));
