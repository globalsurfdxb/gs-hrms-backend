import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  // One .prisma file per module, all in prisma/schema/.
  schema: 'prisma/schema',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  // The CLI (migrate, seed, studio) needs a direct connection: a hosted pooler (Neon, pgbouncer) does not keep the
  // session-level locks migrations take. DIRECT_DATABASE_URL when set, else DATABASE_URL. The app itself always uses
  // DATABASE_URL (src/core/database/prisma.service.ts).
  datasource: {
    url: process.env['DIRECT_DATABASE_URL'] || process.env['DATABASE_URL'],
  },
});
