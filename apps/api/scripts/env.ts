/** The database address from .env (loaded by the package.json scripts). */
export function databaseEnv() {
  const { TURSO_DATABASE_URL, TURSO_AUTH_TOKEN } = process.env;
  if (!TURSO_DATABASE_URL) {
    console.error('TURSO_DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
    process.exit(1);
  }
  return { TURSO_DATABASE_URL, TURSO_AUTH_TOKEN };
}
