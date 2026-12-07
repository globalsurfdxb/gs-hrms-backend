import { localDatabaseUrl, useLocalDatabase } from './local-database.js';

const LOCAL = 'postgresql://hrms:hrms@localhost:5432/hrms?schema=public';

describe('localDatabaseUrl', () => {
  it('accepts a database on this machine', () => {
    expect(localDatabaseUrl({ TEST_DATABASE_URL: LOCAL })).toBe(LOCAL);
    expect(localDatabaseUrl({ TEST_DATABASE_URL: 'postgres://u:p@127.0.0.1:5433/t' })).toContain('127.0.0.1');
    expect(localDatabaseUrl({ TEST_DATABASE_URL: 'postgresql://u:p@[::1]:5432/t' })).toContain('::1');
  });

  it('refuses a missing, invalid, non-postgres or hosted URL — without echoing it', () => {
    expect(() => localDatabaseUrl({})).toThrow(/TEST_DATABASE_URL is not set/);
    expect(() => localDatabaseUrl({ TEST_DATABASE_URL: 'not a url' })).toThrow(/not a valid URL/);
    expect(() => localDatabaseUrl({ TEST_DATABASE_URL: 'mysql://u:p@localhost/t' })).toThrow(/postgresql/);
    const hosted = 'postgresql://owner:s3cret@ep-x-pooler.eu-central-1.aws.neon.tech/db?sslmode=require';
    expect(() => localDatabaseUrl({ TEST_DATABASE_URL: hosted })).toThrow(/on this machine/);
    expect(() => localDatabaseUrl({ TEST_DATABASE_URL: hosted })).not.toThrow(/s3cret|neon/);
    // A host that only starts with "localhost" is not local.
    expect(() => localDatabaseUrl({ TEST_DATABASE_URL: 'postgresql://u:p@localhost.evil.com/t' })).toThrow();
  });
});

describe('useLocalDatabase', () => {
  it('points both URLs at the local database, replacing hosted ones', () => {
    const env: Record<string, string | undefined> = {
      TEST_DATABASE_URL: LOCAL,
      DATABASE_URL: 'postgresql://u:p@ep-x-pooler.neon.tech/db',
      DIRECT_DATABASE_URL: 'postgresql://u:p@ep-x.neon.tech/db',
    };
    useLocalDatabase(env);
    expect(env['DATABASE_URL']).toBe(LOCAL);
    expect(env['DIRECT_DATABASE_URL']).toBe(LOCAL);
  });

  it('changes nothing when the check fails', () => {
    const env: Record<string, string | undefined> = { DATABASE_URL: 'postgresql://u:p@ep-x.neon.tech/db' };
    expect(() => useLocalDatabase(env)).toThrow();
    expect(env['DATABASE_URL']).toBe('postgresql://u:p@ep-x.neon.tech/db');
  });
});
