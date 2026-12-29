import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { bearer } from 'better-auth/plugins/bearer';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from './db/client.ts';
import * as schema from './db/schema.ts';
import { userRoles } from './domain.ts';
import { loggable } from './errors.ts';
import { requiredLine } from './validation.ts';

export type AuthOptions = {
  db: Database;
  /** Signs sessions. At least 32 characters. */
  secret: string;
  /** This API's own address. */
  baseURL: string;
  /** Origins allowed to sign in from a browser. */
  webOrigins: string[];
  sendResetLink: (email: string, url: string) => Promise<void> | void;
};

/** What people may say about themselves, at sign-up and when they edit their profile. */
const profile = z.object({
  name: requiredLine('name'),
  lgu: requiredLine('city or municipality'),
  // Better Auth takes any text here, of any length. Nothing uses it, so don't store it.
  image: z.null('Profile pictures aren’t supported.').optional(),
});

function checkProfile<T extends Record<string, unknown>>(data: T, fields: z.ZodType): T {
  const result = fields.safeParse(data);
  if (!result.success) {
    throw new APIError('BAD_REQUEST', {
      code: 'INVALID_PROFILE',
      message: result.error.issues[0]?.message ?? 'Check your details.',
    });
  }
  return { ...data, ...(result.data as Partial<T>) };
}

export function createAuth({ db, secret, baseURL, webOrigins, sendResetLink }: AuthOptions) {
  // Better Auth would quietly use a publicly known secret instead, and anyone could forge tokens.
  if (secret.length < 32) {
    throw new Error('BETTER_AUTH_SECRET must be at least 32 characters. See .env.example.');
  }
  return betterAuth({
    // With transactions, a sign-up that fails halfway leaves nothing behind. The cost is that it
    // holds the database's one write lock while the password is hashed, so sign-ups, and anything
    // else that writes, wait their turn.
    database: drizzleAdapter(db, { provider: 'sqlite', schema, transaction: true }),
    secret,
    baseURL,
    basePath: '/api/auth',
    trustedOrigins: webOrigins,
    logger: {
      log: (level, message, ...args) =>
        console[level](`[auth] ${loggable(message)}`, ...args.map(loggable)),
    },
    // Hand unexpected errors to the app's onError. Otherwise they're also printed unfiltered.
    onAPIError: { throw: true },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      sendResetPassword: async ({ user, url }) => sendResetLink(user.email, url),
      // Whoever knew the old password shouldn't stay signed in.
      revokeSessionsOnPasswordReset: true,
      // Nor should their phone keep getting notifications. The others are added again at sign-in.
      onPasswordReset: async ({ user }) => {
        await db.delete(schema.pushTokens).where(eq(schema.pushTokens.userId, user.id));
      },
    },
    user: {
      additionalFields: {
        // input: false keeps it out of sign-up and profile edits; only `pnpm set-role` sets it.
        role: { type: [...userRoles], required: true, defaultValue: 'resident', input: false },
        lgu: { type: 'string', required: true },
      },
    },
    databaseHooks: {
      user: {
        create: { before: async (data) => ({ data: checkProfile(data, profile) }) },
        update: { before: async (data) => ({ data: checkProfile(data, profile.partial()) }) },
      },
    },
    // The app has no cookies. It sends the token from its sign-in as `Authorization: Bearer` instead.
    // Only the signed token works, not the plain one that's also in the sign-in answer, where
    // scripts on the dashboard could read it.
    plugins: [bearer({ requireSignature: true })],
    session: {
      // 60 days after it was last used, not 7: residents only open the app when a road needs fixing,
      // and nobody can reset a forgotten password yet.
      expiresIn: 60 * 24 * 60 * 60,
    },
    rateLimit: {
      enabled: true,
      // A Worker's memory isn't shared between its instances, so counts have to be stored.
      storage: 'database',
    },
    advanced: {
      // Already the default, except under a test runner. Set so the tests check it as well.
      disableOriginCheck: false,
      // Set by Cloudflare. Without it every visitor would share one rate limit.
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
export type SessionUser = Auth['$Infer']['Session']['user'];
