import { createApp } from './app.ts';
import { createAuth } from './auth.ts';
import { createDatabase } from './db/client.ts';
import { runJobs, type Job } from './jobs.ts';

const app = createApp((env: Env) => {
  const db = createDatabase(env);
  const webOrigins = env.WEB_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const auth = createAuth({
    db,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    webOrigins,
    sendResetLink: (email, url) => {
      if (env.LOG_RESET_LINKS === 'true') {
        console.log(`[auth] Password reset link for ${email}: ${url}`);
      } else {
        // The caller gets the same answer either way, so say here that nothing was sent.
        console.error('[auth] A password reset was requested, but email isn’t set up yet.');
      }
    },
  });
  return { db, auth, webOrigins, files: env.PHOTOS, jobs: env.JOBS };
});

export default {
  fetch(request, env, ctx) {
    const answer = Promise.resolve(app.fetch(request, env, ctx));
    // Finishes even if the client disconnects. Otherwise the request can stop half-way, leaving a
    // file without its row, or a transaction that keeps every other change waiting.
    ctx.waitUntil(answer.catch(() => {}));
    return answer;
  },
  queue: (batch, env) =>
    runJobs(batch.messages, { db: createDatabase(env), files: env.PHOTOS, ai: env.AI }),
} satisfies ExportedHandler<Env, Job>;
