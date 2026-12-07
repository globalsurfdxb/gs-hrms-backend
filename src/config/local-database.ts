/* The local database (Docker Postgres) that e2e tests and `prisma migrate dev` use. DATABASE_URL may point at a
   shared hosted database (Neon), so tests and migration authoring never read it: they use TEST_DATABASE_URL, and only
   when it is on this machine. Errors name the variable, never its value (it may hold a password). */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** TEST_DATABASE_URL, checked: set, a postgres:// URL, on this machine. Throws otherwise. */
export function localDatabaseUrl(env: Record<string, string | undefined> = process.env): string {
  const raw = env['TEST_DATABASE_URL'];
  if (!raw) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Add the local Docker Postgres to .env: ' +
        'TEST_DATABASE_URL=postgresql://hrms:hrms@localhost:5432/hrms?schema=public (start it with npm run db:up).',
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('TEST_DATABASE_URL is not a valid URL.');
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new Error('TEST_DATABASE_URL must be a postgresql:// URL.');
  }
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new Error(
      'TEST_DATABASE_URL must point at a database on this machine (localhost, 127.0.0.1 or ::1). ' +
        'Tests and local migrations never run against a hosted database.',
    );
  }
  return raw;
}

/** Points DATABASE_URL and DIRECT_DATABASE_URL at the local database. Both are set (not deleted): `dotenv` fills in a
    missing variable from .env, which would bring the hosted URL back. */
export function useLocalDatabase(env: Record<string, string | undefined> = process.env): string {
  const url = localDatabaseUrl(env);
  env['DATABASE_URL'] = url;
  env['DIRECT_DATABASE_URL'] = url;
  return url;
}
