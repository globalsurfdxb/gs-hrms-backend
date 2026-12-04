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
   and swallowed there, as a failed job would be retried rather than fail the request that queued it. */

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

@Injectable()
export class JobsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(JobsService.name);
  private readonly queues = new Map<string, Registered>();
  private readonly schedules: { queue: string; cron: string; tz: string }[] = [];
  private readonly inline: boolean;
  private boss: PgBoss | null = null;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.inline = config.get('JOBS_MODE', { infer: true }) === 'inline';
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

  async onApplicationBootstrap(): Promise<void> {
    if (this.inline) return;
    const boss = new PgBoss({
      connectionString: this.config.get('DATABASE_URL', { infer: true }),
      schema: 'pgboss',
      application_name: 'hrms-jobs',
      max: 4,
    });
    // pg-boss reports connection and maintenance problems as events; never let them crash the API.
    boss.on('error', (err) => this.log.error({ err }, 'Job queue error'));
    await boss.start();
    for (const [name, { handler, spec }] of this.queues) {
      await boss.createQueue(name, {
        retryLimit: spec.retryLimit ?? 5,
        retryDelay: spec.retryDelaySeconds ?? 30,
        retryBackoff: true,
        expireInSeconds: spec.expireInSeconds ?? 300,
        retentionSeconds: 14 * DAY,
        deleteAfterSeconds: 14 * DAY,
      });
      await boss.work<object>(name, { batchSize: 1 }, async ([job]) => {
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
