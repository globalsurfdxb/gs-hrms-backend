import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PgBoss } from 'pg-boss';
import type { Env } from '../../config/env.js';

/* Background jobs (ADR-0007): a queue kept in PostgreSQL by pg-boss, in its own schema `pgboss` (pg-boss creates and
   migrates it on start — it is not part of the Prisma migrations). Modules register a handler per queue in
   `onModuleInit`; workers start once the app has bootstrapped. Jobs must be idempotent: a retry may run a handler
   again, so handlers check their own state first (e.g. "already sent"). Job data carries ids, never personal data or
   secrets — it sits in the database as plain JSON.

   JOBS_MODE=inline (e2e tests) runs the handler at once inside `send`, so tests are deterministic; errors are logged
   and swallowed there, as a failed job would be retried rather than fail the request that queued it.

   Workers find new jobs by asking the database at an interval (LISTEN/NOTIFY is not switched on: it needs a
   session-pinned connection, which a pooled database URL does not give). Each ask is a query out to the database, so
   the interval is outgoing traffic and database wake time around the clock: pg-boss's 2 s default on 13 queues comes
   to roughly 0.6 GB a day, more than a free hosting plan allows. Queues ask every JOBS_POLL_SECONDS (default 30);
   housekeeping queues — any queue with a schedule — every 5 minutes, as their work can wait (see `pollSeconds`).
   pg-boss's own upkeep timers are slowed the same way (`PG_BOSS_UPKEEP`). */

export type JobHandler<T extends object> = (data: T) => Promise<void>;

export interface QueueSpec {
  /** Attempts after the first. Default 5. */
  retryLimit?: number;
  /** First retry delay in seconds, doubling each time (exponential backoff). Default 30. */
  retryDelaySeconds?: number;
  /** A run longer than this is failed and retried. Default 5 minutes. */
  expireInSeconds?: number;
}

export interface SendOptions {
  /** Only one queued / active job per key (e.g. the message id) — a second send with the same key is dropped. */
  key?: string;
  /** Run no earlier than this many seconds from now. */
  delaySeconds?: number;
}

interface Registered {
  handler: JobHandler<object>;
  spec: QueueSpec;
}

const DAY = 86_400;

/** How often a housekeeping queue (one with a schedule) asks for work: nightly clean-ups, the hourly expiry, the
    10-minute scan sweep and the purge after an onboarding discard can all start a few minutes late. */
export const HOUSEKEEPING_POLL_SECONDS = 300;

/** The interval a queue's worker asks for new jobs at: `base` (JOBS_POLL_SECONDS), or the housekeeping interval for
    a queue with a schedule — never faster than `base`. */
export const pollSeconds = (scheduled: boolean, base: number): number =>
  scheduled ? Math.max(HOUSEKEEPING_POLL_SECONDS, base) : base;

/** pg-boss's own upkeep timers, slowed from its defaults (every 5 s to 60 s) for the same reason as the polling.
    Flows (jobs that wait for other jobs) are not used here, so their pass can be rare; a stuck job is now failed and
    retried up to 5 minutes after it expires; the schedule check runs at pg-boss's slowest, so a nightly job starts
    within 45 s of its time. */
export const PG_BOSS_UPKEEP = {
  flowIntervalSeconds: HOUSEKEEPING_POLL_SECONDS,
  superviseIntervalSeconds: HOUSEKEEPING_POLL_SECONDS,
  monitorIntervalSeconds: HOUSEKEEPING_POLL_SECONDS,
  queueCacheIntervalSeconds: HOUSEKEEPING_POLL_SECONDS,
  bamIntervalSeconds: HOUSEKEEPING_POLL_SECONDS,
  instanceHeartbeatSeconds: HOUSEKEEPING_POLL_SECONDS,
  cronMonitorIntervalSeconds: 45,
} as const;

@Injectable()
export class JobsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(JobsService.name);
  private readonly queues = new Map<string, Registered>();
  private readonly schedules: { queue: string; cron: string; tz: string }[] = [];
  private readonly inline: boolean;
  private readonly pollBase: number;
  private boss: PgBoss | null = null;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.inline = config.get('JOBS_MODE', { infer: true }) === 'inline';
    this.pollBase = config.get('JOBS_POLL_SECONDS', { infer: true });
  }

  /** The queue's handler. Call from a module's `onModuleInit` (before the app bootstraps). Queue names are
      `<module>.<what>`, e.g. `hiring.send-mail`. */
  register<T extends object>(queue: string, handler: JobHandler<T>, spec: QueueSpec = {}): void {
    if (this.queues.has(queue)) throw new Error(`Job queue ${queue} is registered twice`);
    this.queues.set(queue, { handler: handler as JobHandler<object>, spec });
  }

  /** A recurring job (cron, e.g. '15 2 * * *') on a registered queue. Not run in inline mode. */
  scheduleDaily(queue: string, cron: string, tz = 'Asia/Dubai'): void {
    this.schedules.push({ queue, cron, tz });
  }

  /** Queues a job. Call after the transaction that made the work has committed. */
  async send<T extends object>(queue: string, data: T, options: SendOptions = {}): Promise<void> {
    const q = this.queues.get(queue);
    if (!q) throw new Error(`Job queue ${queue} is not registered`);
    if (this.inline) {
      await q.handler(data).catch((err: unknown) => this.log.error({ err, queue }, 'Inline job failed'));
      return;
    }
    if (!this.boss) throw new Error('Jobs are not started yet');
    await this.boss.send(queue, data, {
      singletonKey: options.key,
      startAfter: options.delaySeconds,
    });
  }

  /** The pg-boss instance (a unit test replaces it with a stand-in). */
  protected createBoss(): PgBoss {
    return new PgBoss({
      connectionString: this.config.get('DATABASE_URL', { infer: true }),
      schema: 'pgboss',
      application_name: 'hrms-jobs',
      max: 4,
      ...PG_BOSS_UPKEEP,
    });
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.inline) return;
    const boss = this.createBoss();
    // pg-boss reports connection and maintenance problems as events; never let them crash the API.
    boss.on('error', (err) => this.log.error({ err }, 'Job queue error'));
    await boss.start();
    const scheduled = new Set(this.schedules.map((s) => s.queue));
    for (const [name, { handler, spec }] of this.queues) {
      await boss.createQueue(name, {
        retryLimit: spec.retryLimit ?? 5,
        retryDelay: spec.retryDelaySeconds ?? 30,
        retryBackoff: true,
        expireInSeconds: spec.expireInSeconds ?? 300,
        retentionSeconds: 14 * DAY,
        deleteAfterSeconds: 14 * DAY,
      });
      const pollingIntervalSeconds = pollSeconds(scheduled.has(name), this.pollBase);
      await boss.work<object>(name, { batchSize: 1, pollingIntervalSeconds }, async ([job]) => {
        if (job) await handler(job.data);
      });
    }
    for (const s of this.schedules) await boss.schedule(s.queue, s.cron, null, { tz: s.tz });
    this.boss = boss;
  }

  async onApplicationShutdown(): Promise<void> {
    const boss = this.boss;
    this.boss = null;
    await boss?.stop({ graceful: true, timeout: 10_000 });
  }
}
