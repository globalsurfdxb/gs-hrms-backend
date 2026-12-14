import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { ApplicationExit, ApplicationStage, CandidateSource, Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';
import { appliedHistory, type PipelineChange } from '../domain/application.rules.js';
import type { HiringScope } from '../domain/job-scope.js';
import { candidateSearch } from './candidate-search.js';
import { applicationInScope, jobInScope } from './job-scope.where.js';

/** An application as candidate pages list it. `updatedAt` = when it last changed stage (only pipeline moves update
    an application). */
export const APPLICATION_SUMMARY = {
  id: true,
  stage: true,
  exit: true,
  exitFrom: true,
  exitReason: true,
  exitNote: true,
  appliedAt: true,
  updatedAt: true,
  job: {
    select: {
      id: true,
      code: true,
      status: true,
      recruiterId: true,
      requisition: { select: { title: true, hiringManagerId: true } },
    },
  },
} as const satisfies Prisma.ApplicationSelect;

export const STAGE_HISTORY = {
  select: { id: true, at: true, actorLabel: true, from: true, to: true, note: true },
  orderBy: { at: 'asc' },
} as const satisfies Prisma.Application$historyArgs;

const APPLICATION = {
  ...APPLICATION_SUMMARY,
  candidate: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      currentTitle: true,
      currentCompany: true,
      experienceYears: true,
      noticeDays: true,
      currentCity: true,
      source: true,
      tags: true,
      removedAt: true,
    },
  },
  // The next scheduled interview, for the card and the "Next" column (shown only with Interviews → View).
  interviews: {
    where: { status: 'SCHEDULED' },
    orderBy: { startsAt: 'asc' },
    take: 1,
    select: { id: true, round: true, startsAt: true, timezone: true },
  },
} as const satisfies Prisma.ApplicationSelect;

const APPLICATION_DETAIL = { ...APPLICATION, history: STAGE_HISTORY } as const satisfies Prisma.ApplicationSelect;

export type ApplicationRecord = Prisma.ApplicationGetPayload<{ select: typeof APPLICATION }>;
export type ApplicationDetailRecord = Prisma.ApplicationGetPayload<{ select: typeof APPLICATION_DETAIL }>;

export interface PipelineFilter {
  stage?: ApplicationStage;
  exit?: ApplicationExit | 'NONE';
  q?: string;
  source?: CandidateSource;
  tag?: string;
  appliedWithinDays?: number;
  inStageForDays?: number;
  sort: 'applied' | 'name' | 'stage' | 'inStage';
  dir: 'asc' | 'desc';
}

const AUDIT = { module: 'Hiring', entityType: 'application' } as const;
const DAY = 86_400_000;

/* The only place the hiring module touches Prisma for applications. Every pipeline change appends a stage-history
   line and an audit row in one transaction, guarded against concurrent moves (409). */
type Tx = Prisma.TransactionClient;

@Injectable()
export class ApplicationsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** A job's pipeline (board and list). */
  async forJob(jobId: string, f: PipelineFilter, page: number, pageSize: number, now = new Date()) {
    const where: Prisma.ApplicationWhereInput = {
      jobId,
      ...(f.stage && { stage: f.stage, exit: null }),
      ...(f.exit && { exit: f.exit === 'NONE' ? null : f.exit }),
      ...(f.appliedWithinDays && { appliedAt: { gte: new Date(now.getTime() - f.appliedWithinDays * DAY) } }),
      ...(f.inStageForDays && { updatedAt: { lte: new Date(now.getTime() - f.inStageForDays * DAY) } }),
      candidate: {
        AND: [
          f.q ? candidateSearch(f.q) : {},
          f.source ? { source: f.source } : {},
          f.tag ? { tags: { has: f.tag } } : {},
        ],
      },
    };
    const orderBy: Prisma.ApplicationOrderByWithRelationInput =
      f.sort === 'name'
        ? { candidate: { name: f.dir } }
        : f.sort === 'stage'
          ? { stage: f.dir }
          : f.sort === 'inStage'
            ? // Longest in stage first = oldest last move first.
              { updatedAt: f.dir === 'desc' ? 'asc' : 'desc' }
            : { appliedAt: f.dir };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.application.findMany({
        where,
        select: APPLICATION,
        orderBy: [orderBy, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.application.count({ where }),
    ]);
    return { items, total };
  }

  /** An application on a job the caller may see (BR-HIR-022), or null. */
  findVisible(id: string, scope: HiringScope) {
    return this.prisma.application.findFirst({
      where: { AND: [{ id }, applicationInScope(scope)] },
      select: APPLICATION_DETAIL,
    });
  }

  /** A job the caller may see (BR-HIR-022) with what the pipeline rules and the location need, or null. */
  job(id: string, scope: HiringScope) {
    return this.prisma.job.findFirst({
      where: { AND: [{ id }, jobInScope(scope)] },
      select: {
        id: true,
        status: true,
        recruiterId: true,
        requisition: { select: { locationId: true, hiringManagerId: true, location: { select: { currency: true } } } },
      },
    });
  }

  exists(candidateId: string, jobId: string) {
    return this.prisma.application.count({ where: { candidateId, jobId } }).then((n) => n > 0);
  }

  /** Whether the application's offer is out with the candidate (SENT, or EXPIRED and not withdrawn — BR-HIR-050) — it
      blocks exits and leaving the Offer stage (BR-HIR-009, Q7). */
  offerSent(applicationId: string): Promise<boolean> {
    return this.prisma.offer
      .count({ where: { applicationId, status: { in: ['SENT', 'EXPIRED'] } } })
      .then((n) => n > 0);
  }

  /* ---------------------------------------------------------------- writes */

  /** BR-HIR-008: a new application at APPLIED with its first history line. */
  create(candidateId: string, jobId: string, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const id = await this.createIn(tx, candidateId, jobId, actor);
      return tx.application.findUniqueOrThrow({ where: { id }, select: APPLICATION_DETAIL });
    });
  }

  /** `create` in the caller's transaction (accepting an application from the careers page, B2b); returns the id. */
  async createIn(tx: Tx, candidateId: string, jobId: string, actor: AuditActor): Promise<string> {
    const { id } = await tx.application
      .create({
        data: {
          candidateId,
          jobId,
          createdById: actor.id!,
          history: { create: { ...appliedHistory, actorId: actor.id, actorLabel: actor.label } },
        },
        select: { id: true },
      })
      .catch((e: unknown) => {
        if ((e as { code?: string }).code === 'P2002') {
          throw conflict('application.already_applied', 'This candidate has already applied to this job');
        }
        throw e;
      });
    await this.audit.record(
      {
        ...AUDIT,
        actor,
        action: 'application.created',
        entityId: id,
        after: { candidateId, jobId, stage: 'APPLIED' },
      },
      tx,
    );
    return id;
  }

  /** Applies a pipeline change (BR-HIR-009) with its history line and audit row. */
  change(before: ApplicationDetailRecord, c: PipelineChange, action: string, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      await this.applyChange(tx, before, c, action, actor);
      return tx.application.findUniqueOrThrow({ where: { id: before.id }, select: APPLICATION_DETAIL });
    });
  }

  /** The pipeline change itself, inside the caller's transaction (also used when scheduling an interview moves the
      candidate forward). Guarded by `updatedAt`: a concurrent move → 409. */
  async applyChange(
    tx: Prisma.TransactionClient,
    before: { id: string; updatedAt: Date; stage: ApplicationStage; exit: ApplicationExit | null },
    c: PipelineChange,
    action: string,
    actor: AuditActor,
  ): Promise<void> {
    const { count } = await tx.application.updateMany({
      where: { id: before.id, updatedAt: before.updatedAt },
      data: { stage: c.stage, exit: c.exit, exitFrom: c.exitFrom, exitReason: c.exitReason, exitNote: c.exitNote },
    });
    if (count === 0) {
      throw conflict('application.changed', 'This application was changed by someone else. Reload it and try again.');
    }
    await tx.stageChange.create({
      data: { applicationId: before.id, actorId: actor.id, actorLabel: actor.label, ...c.history },
    });
    await this.audit.record(
      {
        ...AUDIT,
        actor,
        action,
        entityId: before.id,
        before: { stage: before.stage, exit: before.exit },
        after: { stage: c.stage, exit: c.exit, reason: c.exitReason },
      },
      tx,
    );
  }
}
