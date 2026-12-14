import { Injectable } from '@nestjs/common';
import type { JobPostingBoard, JobPostingRemoval, Prisma } from '../../../generated/prisma/client.js';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { dateOfDay } from '../../../shared/time/calendar-day.js';
import type { HiringScope } from '../domain/job-scope.js';
import { jobInScope } from './job-scope.where.js';

/* Where a job is posted on the boards (job distribution B3, BR-HIR-070). Every read goes through the job's scope
   (BR-HIR-022) in the query. Every write locks the job row (FOR SHARE: a status change waits), writes the posting, a
   job History entry and an audit row in one transaction. Rows are never deleted (trigger); a removed one is final. */

type Tx = Prisma.TransactionClient;

export const POSTING = {
  id: true,
  jobId: true,
  board: true,
  boardName: true,
  url: true,
  postedOn: true,
  status: true,
  removedOn: true,
  removedReason: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { id: true, fullName: true } },
  removedBy: { select: { id: true, fullName: true } },
} as const satisfies Prisma.JobPostingSelect;

export type PostingRecord = Prisma.JobPostingGetPayload<{ select: typeof POSTING }>;

/** The job a posting belongs to, as far as postings need it. */
export const POSTING_JOB = {
  id: true,
  code: true,
  status: true,
  requisition: { select: { title: true, location: { select: { timezone: true } } } },
} as const satisfies Prisma.JobSelect;

export type PostingJob = Prisma.JobGetPayload<{ select: typeof POSTING_JOB }>;

export interface PostingFields {
  board: JobPostingBoard;
  boardName: string;
  url: string;
  postedOn: string;
}

export interface PostingWrite {
  history: string;
  action: string;
  before?: Prisma.InputJsonObject;
  after: Prisma.InputJsonObject;
}

@Injectable()
export class JobPostingsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  job(jobId: string, scope: HiringScope): Promise<PostingJob | null> {
    return this.prisma.job.findFirst({ where: { AND: [{ id: jobId }, jobInScope(scope)] }, select: POSTING_JOB });
  }

  list(jobId: string): Promise<PostingRecord[]> {
    return this.prisma.jobPosting.findMany({
      where: { jobId },
      select: POSTING,
      orderBy: [{ postedOn: 'desc' }, { createdAt: 'desc' }],
    });
  }

  find(jobId: string, id: string): Promise<PostingRecord | null> {
    return this.prisma.jobPosting.findFirst({ where: { id, jobId }, select: POSTING });
  }

  /** D11: LIVE postings on jobs in scope that are not OPEN — what to take down from the boards. */
  takeDown(scope: HiringScope) {
    return this.prisma.jobPosting.findMany({
      where: { status: 'LIVE', job: { AND: [{ status: { not: 'OPEN' } }, jobInScope(scope)] } },
      select: { ...POSTING, job: { select: POSTING_JOB } },
      orderBy: [{ postedOn: 'asc' }, { id: 'asc' }],
      take: 500,
    });
  }

  /** Records a posting after `check(job)` passed on the locked job row. */
  create(
    jobId: string,
    check: (job: PostingJob) => PostingFields,
    write: (fields: PostingFields) => PostingWrite,
    actor: AuditActor,
  ): Promise<PostingRecord> {
    return this.prisma.$transaction(async (tx) => {
      const job = await this.lockedJob(tx, jobId);
      const fields = check(job);
      const w = write(fields);
      const row = await tx.jobPosting.create({
        data: { jobId, ...fields, postedOn: dateOfDay(fields.postedOn), createdById: actor.id! },
        select: POSTING,
      });
      await this.record(tx, jobId, row.id, w, actor);
      return row;
    });
  }

  /** Corrects or removes a posting, guarded by its `updatedAt` and LIVE status; `apply` re-checks on the locked rows and
      returns the columns to change, or null when nothing changes. */
  change(
    jobId: string,
    id: string,
    version: Date,
    apply: (
      posting: PostingRecord,
      job: PostingJob,
    ) => { data: Prisma.JobPostingUpdateManyMutationInput; write: PostingWrite } | null,
    actor: AuditActor,
  ): Promise<{ posting: PostingRecord; changed: boolean } | 'changed' | 'missing'> {
    return this.prisma.$transaction(async (tx) => {
      const job = await this.lockedJob(tx, jobId);
      await tx.$queryRaw`SELECT id FROM job_postings WHERE id = ${id}::uuid AND job_id = ${jobId}::uuid FOR UPDATE`;
      const before = await tx.jobPosting.findFirst({ where: { id, jobId }, select: POSTING });
      if (!before) return 'missing';
      if (before.updatedAt.getTime() !== version.getTime()) return 'changed';
      const next = apply(before, job);
      if (!next) return { posting: before, changed: false };
      await tx.jobPosting.update({ where: { id }, data: next.data });
      await this.record(tx, jobId, id, next.write, actor);
      return { posting: await tx.jobPosting.findUniqueOrThrow({ where: { id }, select: POSTING }), changed: true };
    });
  }

  private async lockedJob(tx: Tx, jobId: string): Promise<PostingJob> {
    await tx.$queryRaw`SELECT id FROM jobs WHERE id = ${jobId}::uuid FOR SHARE`;
    return tx.job.findUniqueOrThrow({ where: { id: jobId }, select: POSTING_JOB });
  }

  private async record(tx: Tx, jobId: string, postingId: string, w: PostingWrite, actor: AuditActor) {
    await tx.jobEvent.create({ data: { jobId, actorId: actor.id, actorLabel: actor.label, text: w.history } });
    await this.audit.record(
      {
        actor,
        module: 'Hiring',
        action: w.action,
        entityType: 'job_posting',
        entityId: postingId,
        before: w.before,
        after: { jobId, ...w.after },
      },
      tx,
    );
  }
}

export type { JobPostingRemoval };
