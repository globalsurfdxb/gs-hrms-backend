import { validateEnv } from './env.js';

const key = Buffer.alloc(32, 1).toString('base64');
const production = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://hrms.example.com',
  DATABASE_URL: 'postgresql://hrms@localhost/hrms',
  SESSION_COOKIE_SECRET: 'x'.repeat(32),
  FIELD_ENCRYPTION_KEY: key,
  FIELD_BLIND_INDEX_KEY: key,
};
const entra = {
  ENTRA_TENANT_ID: 'tenant',
  ENTRA_CLIENT_ID: 'client',
  ENTRA_CLIENT_SECRET: 'secret',
  ENTRA_REDIRECT_URI: 'https://hrms.example.com/api/auth/callback',
};

describe('production sign-in configuration', () => {
  it('starts without Microsoft sign-in (the password form is the way in for now)', () => {
    expect(validateEnv(production).DEV_LOGIN_PASSWORD).toBe('demo1234');
    expect(validateEnv({ ...production, ...entra }).ENTRA_TENANT_ID).toBe('tenant');
  });

  it('never allows the persona picker', () => {
    expect(() => validateEnv({ ...production, AUTH_DEV_LOGIN: 'true' })).toThrow(/AUTH_DEV_LOGIN/);
  });
});

describe('database URLs', () => {
  it('takes an optional direct URL; empty counts as not set', () => {
    expect(validateEnv(production).DIRECT_DATABASE_URL).toBeUndefined();
    expect(validateEnv({ ...production, DIRECT_DATABASE_URL: '' }).DIRECT_DATABASE_URL).toBeUndefined();
    const direct = 'postgresql://hrms@db.example.com/hrms?sslmode=require';
    expect(validateEnv({ ...production, DIRECT_DATABASE_URL: direct }).DIRECT_DATABASE_URL).toBe(direct);
  });

  it('still needs DATABASE_URL, and never echoes values', () => {
    const { DATABASE_URL: _, ...rest } = production;
    expect(() => validateEnv({ ...rest, DIRECT_DATABASE_URL: 'postgresql://u:s3cret@x/db' })).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ ...rest, DIRECT_DATABASE_URL: 'postgresql://u:s3cret@x/db' })).not.toThrow(/s3cret/);
  });
});

describe('file storage', () => {
  const development = { ...production, NODE_ENV: 'development', APP_ORIGIN: 'http://localhost:3000' };

  it('keeps the local disk store to development and tests', () => {
    expect(validateEnv({ ...development, FILE_STORAGE_PROVIDER: 'local' }).FILE_LOCAL_DIR).toBe('.local-files');
    expect(() => validateEnv({ ...production, FILE_STORAGE_PROVIDER: 'local' })).toThrow(/FILE_STORAGE_PROVIDER/);
  });

  it('needs the Dropbox credentials for Dropbox', () => {
    expect(() => validateEnv({ ...production, FILE_STORAGE_PROVIDER: 'dropbox' })).toThrow(/DROPBOX_REFRESH_TOKEN/);
  });
});

describe('background jobs', () => {
  it('workers ask for new jobs every 30 seconds unless set; 1 to 300 seconds allowed', () => {
    expect(validateEnv(production).JOBS_POLL_SECONDS).toBe(30);
    expect(validateEnv({ ...production, JOBS_POLL_SECONDS: '5' }).JOBS_POLL_SECONDS).toBe(5);
    expect(() => validateEnv({ ...production, JOBS_POLL_SECONDS: '0' })).toThrow(/JOBS_POLL_SECONDS/);
    expect(() => validateEnv({ ...production, JOBS_POLL_SECONDS: '301' })).toThrow(/JOBS_POLL_SECONDS/);
    expect(() => validateEnv({ ...production, JOBS_POLL_SECONDS: '2.5' })).toThrow(/JOBS_POLL_SECONDS/);
  });
});

describe('PDF converter (Gotenberg)', () => {
  it('takes a username and password only together', () => {
    expect(validateEnv({ ...production, GOTENBERG_USERNAME: 'hrms', GOTENBERG_PASSWORD: 'p' }).GOTENBERG_PASSWORD).toBe(
      'p',
    );
    expect(() => validateEnv({ ...production, GOTENBERG_USERNAME: 'hrms' })).toThrow(/GOTENBERG_PASSWORD/);
    expect(() => validateEnv({ ...production, GOTENBERG_PASSWORD: 'p' })).toThrow(/GOTENBERG_USERNAME/);
  });

  it('refuses a public https converter without a password in production, and never echoes the value', () => {
    const open = () => validateEnv({ ...production, GOTENBERG_URL: 'https://pdf.example.com' });
    expect(open).toThrow(/GOTENBERG_PASSWORD/);
    expect(open).not.toThrow('pdf.example.com');
    expect(validateEnv({ ...production, GOTENBERG_URL: 'http://gotenberg:3000' }).GOTENBERG_URL).toBe(
      'http://gotenberg:3000',
    );
    expect(validateEnv({ ...production, GOTENBERG_URL: '' }).GOTENBERG_URL).toBeUndefined();
  });
});
