import { createClient } from '@libsql/client/web';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';

import * as schema from './schema.ts';

export type Database = LibSQLDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Turso over HTTP, the only way a Worker can reach it. */
export function createDatabase(env: {
  TURSO_DATABASE_URL: string;
  TURSO_AUTH_TOKEN?: string;
}): Database {
  const client = createClient({
    url: env.TURSO_DATABASE_URL,
    authToken: env.TURSO_AUTH_TOKEN || undefined,
  });
  return drizzle(client, { schema });
}
