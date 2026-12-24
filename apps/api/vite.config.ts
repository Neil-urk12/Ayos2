import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [cloudflare()],
  // cors: false lets the API answer cross-origin checks itself, as it does once deployed. Vite's own
  // answer doesn't allow cookies, which would stop the dashboard signing in.
  server: { port: 8787, strictPort: true, cors: false },
});
