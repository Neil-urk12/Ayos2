import { createApp } from './app.ts';
import { createAuth } from './auth.ts';
import { dashboardPage } from './dashboard.ts';
import { createDatabase } from './db/client.ts';
import { runJobs, type Job, type Jobs } from './jobs.ts';

/** Notifications have their own queue, so that they and photo checks never wait for each other. */
const queues = (env: Env): Jobs => ({
  send(job, options) {
    const isNotification = job.type === 'notify' || job.type === 'check-receipts';
    return (isNotification ? env.NOTIFICATIONS : env.JOBS).send(job, options);
  },
});

const app = createApp((env: Env) => {
  const db = createDatabase(env);
  const address = URL.parse(env.BETTER_AUTH_URL)?.origin;
  // Otherwise the logs would only say that a URL is invalid, not which setting is wrong.
  if (!address?.startsWith('http')) {
    throw new Error('BETTER_AUTH_URL must be a full address, with https://. See .env.example.');
  }
  // Once deployed, the dashboard is on the API's own address.
  const webOrigins = [address, ...(env.WEB_ORIGINS?.split(',') ?? [])]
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
  return { db, auth, webOrigins, files: env.PHOTOS, jobs: queues(env) };
});

export default {
  fetch(request, env, ctx) {
    const answer = dashboardPage(request, env.ASSETS).then(
      (page) => page ?? app.fetch(request, env, ctx),
    );
    // Finishes even if the client disconnects. Otherwise the request can stop half-way, leaving a
    // file without its row, or a transaction that keeps every other change waiting.
    ctx.waitUntil(answer.catch(() => {}));
    return answer;
  },
  queue: (batch, env) =>
    runJobs(batch.messages, {
      db: createDatabase(env),
      files: env.PHOTOS,
      ai: env.AI,
      jobs: queues(env),
      expoToken: env.EXPO_ACCESS_TOKEN,
    }),
} satisfies ExportedHandler<Env, Job>;
