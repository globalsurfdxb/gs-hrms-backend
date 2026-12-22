import { z } from 'zod';

/* Every environment variable the app reads, validated once at startup. The app refuses to boot on an invalid or
   unsafe configuration instead of failing later at request time. Read values through ConfigService<Env, true>. */

const base64Key = z
  .string()
  .refine(
    (v) => Buffer.from(v, 'base64').length === 32,
    'must be a base64-encoded 32-byte key (openssl rand -base64 32)',
  );

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3001),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    APP_ORIGIN: z.url(),
    /** Reverse proxies in front of the app (Front Door → App Service = 2). 0 locally. Controls req.ip, unless the
        frontend's proxy vouches for the visitor's IP (FRONTEND_PROXY_SECRET). */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    /** Shared with the frontend's Vercel route, which sends it in X-HRMS-Proxy-Secret on every /api request it
        forwards: only then is the visitor's address taken from X-HRMS-Client-IP (core/http/client-ip.ts). At least 32
        characters. Not set = req.ip from TRUST_PROXY_HOPS alone. */
    FRONTEND_PROXY_SECRET: z.union([z.literal(''), z.string().min(32)]).optional(),

    /** The app's connection (Prisma, pg-boss). Hosted (Neon): the pooled URL. */
    DATABASE_URL: z.string().min(1),
    /** Hosted (Neon): the direct, unpooled URL. Only the Prisma CLI and the seed use it (prisma.config.ts) — migrations
        need a direct connection. Not set = DATABASE_URL. */
    DIRECT_DATABASE_URL: z.string().optional(),

    SESSION_COOKIE_SECRET: z.string().min(32),
    SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(30),
    SESSION_ABSOLUTE_HOURS: z.coerce.number().int().positive().default(12),

    /** Persona picker (sign in by employee code, no password). Never in production. */
    AUTH_DEV_LOGIN: bool,
    /** The seeded demo accounts (…@hrms.local) sign in with DEV_LOGIN_PASSWORD on the email + password form. Default
        on; turn it off once real accounts (/api/accounts) are in use — the shared password then stops working and the
        demo list (GET /api/auth/dev/personas) is empty. */
    AUTH_DEMO_ACCOUNTS: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    /** Shared password of the demo accounts for the email + password form (on everywhere until Microsoft sign-in). */
    DEV_LOGIN_PASSWORD: z.string().min(8).default('demo1234'),
    ENTRA_TENANT_ID: z.string().optional(),
    ENTRA_CLIENT_ID: z.string().optional(),
    ENTRA_CLIENT_SECRET: z.string().optional(),
    ENTRA_REDIRECT_URI: z.url().optional(),

    FIELD_ENCRYPTION_KEY: base64Key,
    FIELD_BLIND_INDEX_KEY: base64Key,

    AZURE_STORAGE_CONNECTION_STRING: z.string().optional(),
    AZURE_STORAGE_ACCOUNT_URL: z.string().optional(),
    /** Private files (core/files, docs/files.md): where new files are stored. `local` = a folder on this machine, for
        development and tests only (refused in production). */
    FILE_STORAGE_PROVIDER: z.enum(['disabled', 'dropbox', 'local']).default('disabled'),
    /** The local store's folder (git-ignored). */
    FILE_LOCAL_DIR: z.string().min(1).default('.local-files'),
    DROPBOX_APP_KEY: z.string().optional(),
    DROPBOX_APP_SECRET: z.string().optional(),
    DROPBOX_REFRESH_TOKEN: z.string().optional(),
    /** Malware scanner (ClamAV clamd, docs/files.md): `tcp://host:3310`. Not set = files that need a scan stay pending. */
    CLAMAV_URL: z
      .string()
      .regex(/^(tcp:\/\/[^\s/]+:\d+)?$/, 'must look like tcp://host:3310')
      .optional(),
    /** Temporary accepted risk (decided 2026-12-15, until the move to Azure): without CLAMAV_URL, `true` opens the
        careers apply form anyway and stores CVs unscanned (NOT_SCANNED, shown as such to HR). With a scanner it changes
        nothing — CVs are always scanned when they can be. Remove it once a scanner runs. */
    CAREERS_ALLOW_UNSCANNED_CVS: bool,
    /** Cloudflare Turnstile (core/turnstile), the bot check on the careers apply form. Not set = the form stays closed. */
    TURNSTILE_SECRET_KEY: z.string().optional(),
    /** Cloudflare's siteverify unless set (a stand-in in the e2e tests). */
    TURNSTILE_VERIFY_URL: z.url().optional(),
    /** Outgoing mail (core/mail). Locally Mailpit: smtp://localhost:1025. Not set = sending is off (mail.not_configured). */
    SMTP_URL: z.string().optional(),
    /** Background jobs: pg-boss (default) or inline — run at once inside the request; e2e tests only. */
    JOBS_MODE: z.enum(['pgboss', 'inline']).default('pgboss'),
    /** How often each worker asks the database for new jobs, in seconds (pg-boss's own default is 2). Every ask is a
        query sent out to the database, so on a hosted service it is outgoing traffic all day and keeps the database
        awake; 30 keeps that small and an email still goes out within half a minute. Housekeeping queues (those with a
        schedule) ask every 5 minutes whatever this is. */
    JOBS_POLL_SECONDS: z.coerce.number().int().min(1).max(300).default(30),
    /** PDF converter (core/pdf). Locally http://localhost:3002. Not set = PDFs are off (pdf.unavailable). */
    GOTENBERG_URL: z.string().optional(),
    /** Gotenberg's basic authentication (its --api-enable-basic-auth), sent with every request. Needed when the converter
        has a public address (a hosted web service); a private, internal-only converter needs none. Both or neither. */
    GOTENBERG_USERNAME: z.string().optional(),
    GOTENBERG_PASSWORD: z.string().optional(),
  })
  .transform((e) => ({
    ...e,
    // Empty strings from .env count as "not set".
    DIRECT_DATABASE_URL: e.DIRECT_DATABASE_URL || undefined,
    ENTRA_TENANT_ID: e.ENTRA_TENANT_ID || undefined,
    ENTRA_CLIENT_ID: e.ENTRA_CLIENT_ID || undefined,
    ENTRA_CLIENT_SECRET: e.ENTRA_CLIENT_SECRET || undefined,
    CLAMAV_URL: e.CLAMAV_URL || undefined,
    FRONTEND_PROXY_SECRET: e.FRONTEND_PROXY_SECRET || undefined,
    TURNSTILE_SECRET_KEY: e.TURNSTILE_SECRET_KEY || undefined,
    GOTENBERG_URL: e.GOTENBERG_URL || undefined,
    GOTENBERG_USERNAME: e.GOTENBERG_USERNAME || undefined,
    GOTENBERG_PASSWORD: e.GOTENBERG_PASSWORD || undefined,
  }))
  .superRefine((e, ctx) => {
    if (e.FILE_STORAGE_PROVIDER === 'dropbox') {
      for (const key of ['DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN'] as const) {
        if (!e[key])
          ctx.addIssue({ code: 'custom', path: [key], message: 'is required when Dropbox storage is enabled' });
      }
    }
    if (!e.GOTENBERG_USERNAME !== !e.GOTENBERG_PASSWORD) {
      const missing = e.GOTENBERG_USERNAME ? 'GOTENBERG_PASSWORD' : 'GOTENBERG_USERNAME';
      ctx.addIssue({ code: 'custom', path: [missing], message: 'Gotenberg username and password are set together' });
    }
    if (e.NODE_ENV !== 'production') return;
    // A converter on a public (https) address without a password is open to anyone: refuse it.
    if (e.GOTENBERG_URL?.startsWith('https://') && !e.GOTENBERG_PASSWORD)
      ctx.addIssue({
        code: 'custom',
        path: ['GOTENBERG_PASSWORD'],
        message: 'is required for a converter on a public https address',
      });
    if (e.AUTH_DEV_LOGIN)
      ctx.addIssue({ code: 'custom', path: ['AUTH_DEV_LOGIN'], message: 'dev login must be off in production' });
    if (e.FILE_STORAGE_PROVIDER === 'local')
      ctx.addIssue({
        code: 'custom',
        path: ['FILE_STORAGE_PROVIDER'],
        message: 'the local file store is for development and tests only',
      });
    // Microsoft sign-in (ENTRA_*) is optional for now: the email + password form is the way in until it is set up.
    if (!e.APP_ORIGIN.startsWith('https://'))
      ctx.addIssue({ code: 'custom', path: ['APP_ORIGIN'], message: 'must be https in production' });
  });

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    // Names only — never echo values, they may be secrets.
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return parsed.data;
}
