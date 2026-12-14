import 'dotenv/config';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useLocalDatabase } from '../src/config/local-database.js';

// E2E tests write data: never against DATABASE_URL from .env, which may be the shared hosted database. They use
// TEST_DATABASE_URL (the local Docker Postgres) and refuse to run if it is missing or not on this machine.
useLocalDatabase();

// E2E runs always use dev login and never production settings.
process.env['NODE_ENV'] = 'test';
process.env['AUTH_DEV_LOGIN'] = 'true';
process.env['LOG_LEVEL'] = 'error';
process.env['JOBS_MODE'] = 'inline';

// Files go to the local disk store in a temporary folder — never to Dropbox or a folder set in .env (test/files.ts).
process.env['FILE_STORAGE_PROVIDER'] = 'local';
process.env['FILE_LOCAL_DIR'] = join(tmpdir(), 'hrms-e2e-files');
for (const key of ['DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN']) process.env[key] = '';

// No malware scanner or bot check unless a test starts its own stand-ins (test/hiring/careers-apply.e2e-spec.ts).
for (const key of ['CLAMAV_URL', 'TURNSTILE_SECRET_KEY']) process.env[key] = '';
