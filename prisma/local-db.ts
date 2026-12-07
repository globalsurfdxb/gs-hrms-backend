import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { useLocalDatabase } from '../src/config/local-database.js';

/* Prisma commands that must only ever touch the local Docker database (TEST_DATABASE_URL, checked to be on this
   machine), whatever DATABASE_URL / DIRECT_DATABASE_URL say — those may be the shared hosted database.
     npm run db:migrate -- --name <what>   prisma migrate dev (create and apply a migration)
     npm run db:test:prepare               prisma migrate deploy + prisma db seed (before e2e tests)
   The hosted database only gets `npm run db:deploy` (prisma migrate deploy). */

const [command, ...args] = process.argv.slice(2);
const steps: Record<string, string[][]> = {
  migrate: [['migrate', 'dev', ...args]],
  prepare: [
    ['migrate', 'deploy'],
    ['db', 'seed'],
  ],
};

const run = command ? steps[command] : undefined;
if (!run) {
  console.error('Usage: tsx prisma/local-db.ts migrate [prisma migrate dev options] | prepare');
  process.exit(2);
}

try {
  useLocalDatabase();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
console.log('Using the local database (TEST_DATABASE_URL).');

// The Prisma CLI run with this Node (no shell, so no argument is interpreted by one).
const prisma = createRequire(import.meta.url).resolve('prisma/build/index.js');
for (const step of run) {
  const r = spawnSync(process.execPath, [prisma, ...step], { stdio: 'inherit', env: process.env });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
