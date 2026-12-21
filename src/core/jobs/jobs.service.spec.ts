import type { ConfigService } from '@nestjs/config';
import { PgBoss } from 'pg-boss';
import type { Env } from '../../config/env.js';
import { HOUSEKEEPING_POLL_SECONDS, JobsService, PG_BOSS_UPKEEP, pollSeconds } from './jobs.service.js';

const config = (values: Partial<Env>) =>
  ({
    get: (key: keyof Env) => ({ JOBS_MODE: 'pgboss', DATABASE_URL: 'postgresql://x', ...values })[key],
  }) as unknown as ConfigService<Env, true>;

/** JobsService on a stand-in pg-boss that records how each worker was started (no database). */
class Recorded extends JobsService {
  readonly workers = new Map<string, object>();
  protected override createBoss(): PgBoss {
    const workers = this.workers;
    return {
      on: () => undefined,
      start: async () => undefined,
      createQueue: async () => undefined,
      work: async (name: string, options: object) => void workers.set(name, options),
      schedule: async () => undefined,
      stop: async () => undefined,
    } as unknown as PgBoss;
  }
}

describe('how often workers ask the database for jobs', () => {
  it('a queue with work on demand asks every JOBS_POLL_SECONDS; a queue with a schedule every 5 minutes', () => {
    expect(pollSeconds(false, 30)).toBe(30);
    expect(pollSeconds(true, 30)).toBe(HOUSEKEEPING_POLL_SECONDS);
    expect(HOUSEKEEPING_POLL_SECONDS).toBe(300);
  });

  it('never asks faster than JOBS_POLL_SECONDS, also for a housekeeping queue', () => {
    expect(pollSeconds(true, 300)).toBe(300);
    expect(pollSeconds(true, 2)).toBe(300);
    expect(pollSeconds(false, 2)).toBe(2);
  });

  it('starts each worker with its interval, never pg-boss’s 2-second default', async () => {
    const jobs = new Recorded(config({ JOBS_POLL_SECONDS: 30 }));
    jobs.register('test.send', async () => {});
    jobs.register('test.nightly', async () => {});
    jobs.scheduleDaily('test.nightly', '0 3 * * *');
    await jobs.onApplicationBootstrap();
    expect(jobs.workers.get('test.send')).toEqual({ batchSize: 1, pollingIntervalSeconds: 30 });
    expect(jobs.workers.get('test.nightly')).toEqual({ batchSize: 1, pollingIntervalSeconds: 300 });
    await jobs.onApplicationShutdown();
  });

  it('slows pg-boss’s own upkeep to every 5 minutes (schedule check 45 s), in values pg-boss accepts', () => {
    expect(PG_BOSS_UPKEEP).toEqual({
      flowIntervalSeconds: 300,
      superviseIntervalSeconds: 300,
      monitorIntervalSeconds: 300,
      queueCacheIntervalSeconds: 300,
      bamIntervalSeconds: 300,
      instanceHeartbeatSeconds: 300,
      cronMonitorIntervalSeconds: 45,
    });
    // pg-boss checks its options in the constructor, before it connects.
    expect(() => new PgBoss({ connectionString: 'postgresql://x', ...PG_BOSS_UPKEEP })).not.toThrow();
  });

  it('starts no workers in inline mode (e2e tests)', async () => {
    const jobs = new Recorded(config({ JOBS_MODE: 'inline', JOBS_POLL_SECONDS: 30 }));
    jobs.register('test.send', async () => {});
    await jobs.onApplicationBootstrap();
    expect(jobs.workers.size).toBe(0);
  });
});
