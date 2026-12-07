import 'dotenv/config';
import { useLocalDatabase } from '../src/config/local-database.js';

// E2E tests write data: never against DATABASE_URL from .env, which may be the shared hosted database. They use
// TEST_DATABASE_URL (the local Docker Postgres) and refuse to run if it is missing or not on this machine.
useLocalDatabase();

// E2E runs always use dev login and never production settings.
process.env['NODE_ENV'] = 'test';
process.env['AUTH_DEV_LOGIN'] = 'true';
process.env['LOG_LEVEL'] = 'error';
process.env['JOBS_MODE'] = 'inline';
