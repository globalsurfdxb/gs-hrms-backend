import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { InterviewMode, InterviewRound, InterviewStatus, Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';
import type { PipelineChange } from '../domain/application.rules.js';
import type { HiringScope } from '../domain/job-scope.js';
import { ApplicationsRepository } from './applications.repository.js';
import { panelAccessCutoff } from '../domain/candidate-retention.js';
import { applicationInScope } from './job-scope.where.js';
import { PERSON } from './requisitions.repository.js';

const INTERVIEW = {
  id: true,
  round: true,
  startsAt: true,
  endsAt: true,
  durationMin: true,
  timezone: true,
  mode: true,
  link: true,
  notes: true,
  status: true,
  rescheduleCount: true,
  createdAt: true,
  updatedAt: true,
  scheduledBy: PERSON,
  panel: { select: { employee: PERSON }, orderBy: { employee: { fullName: 'asc' } } },
  application: {
    select: {
      id: true,
      stage: true,
      exit: true,
      candidate: { select: { id: true, name: true } },
      job: {
        select: {
          id: true,
          code: true,
          status: true,
          requisition: { select: { title: true, location: { select: { id: true, name: true } } } },
        },
      },
    },
  },
} as const satisfies Prisma.InterviewSelect;

export type InterviewRecord = Prisma.InterviewGetPayload<{ select: typeof INTERVIEW }>;

/** What scheduling needs from the application. */
const FOR_SCHEDULING = {
  id: true,
  stage: true,
  exit: true,
  updatedAt: true,
  job: { select: { status: true, requisition: { select: { location: { select: { id: true, timezone: true } } } } } },
} as const satisfies Prisma.ApplicationSelect;

export type SchedulingApplication = Prisma.ApplicationGetPayload<{ select: typeof FOR_SCHEDULING }>;

export interface InterviewData {
  startsAt: Date;
  endsAt: Date;
  durationMin: number;
  mode: InterviewMode;
  link: string;
}

export interface InterviewFilter {
  when: 'upcoming' | 'awaiting' | 'past' | 'all';
  locationId?: string;
  jobId?: string;
  applicationId?: string;
}

const AUDIT = { module: 'Hiring', entityType: 'interview' } as const;

/** Scheduled and not yet over: the "upcoming" list. */
const upcomingAt = (now: Date): Prisma.InterviewWhereInput => ({ status: 'SCHEDULED', endsAt: { gte: now } });
/** Still scheduled but already over: nobody marked it done or cancelled it (the "awaiting" list). */
const awaitingAt = (now: Date): Prisma.InterviewWhereInput => ({ status: 'SCHEDULED', endsAt: { lt: now } });
const inLocation = (locationId: string): Prisma.InterviewWhereInput => ({
  application: { job: { requisition: { locationId } } },
});

/** BR-HIR-056 (Q10, decided 2026-12-11): a panelist sees a candidate through an interview they are on that was not
    cancelled, on an application that is still open, on hold, or ended (rejected, withdrawn, hired) less than 30 days
    ago — the ending is the application's latest stage change, so "a change in the last 30 days" covers it. */
const panelAccess = (employeeId: string, now: Date) => {
  const mine = { status: { not: 'CANCELLED' }, panel: { some: { employeeId } } } satisfies Prisma.InterviewWhereInput;
  const onPanel = {
    interviews: { some: mine },
    OR: [
      { exit: null, stage: { not: 'HIRED' } },
      { exit: 'ON_HOLD' },
      { history: { some: { at: { gte: panelAccessCutoff(now) } } } },
    ],
  } satisfies Prisma.ApplicationWhereInput;
  return { mine, onPanel };
};

/* The only place the hiring module touches Prisma for interviews. Reads go through the BR-HIR-022 scope of the
   application behind the interview; writes run in a transaction with their audit row (and, when scheduling moves the
   candidate forward, the stage change), guarded against concurrent edits (409). */
@Injectable()
export class InterviewsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly applications: ApplicationsRepository,
  ) {}

  async list(scope: HiringScope, f: InterviewFilter, page: number, pageSize: number, now = new Date()) {
    const upcoming = upcomingAt(now);
    const where: Prisma.InterviewWhereInput = {
      AND: [
        { application: applicationInScope(scope) },
        f.when === 'upcoming'
          ? upcoming
          : f.when === 'awaiting'
            ? awaitingAt(now)
            : f.when === 'past'
              ? { NOT: upcoming }
              : {},
        f.applicationId ? { applicationId: f.applicationId } : {},
        f.jobId ? { application: { jobId: f.jobId } } : {},
        f.locationId ? inLocation(f.locationId) : {},
      ],
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.interview.findMany({
        where,
        select: INTERVIEW,
        orderBy: [{ startsAt: f.when === 'past' || f.when === 'awaiting' ? 'desc' : 'asc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.interview.count({ where }),
    ]);
    return { items, total };
  }

  /** The Interviews page counts over the interviews the caller may see (BR-HIR-022). "Today" and "this week" end at
      each timezone's own local midnight (`windows`), so the timezones present come first. */
  async summary(
    scope: HiringScope,
    locationId: string | undefined,
    now: Date,
    windows: (timezone: string) => { dayEnd: Date; weekEnd: Date },
  ) {
    const visible: Prisma.InterviewWhereInput = {
      AND: [{ application: applicationInScope(scope) }, locationId ? inLocation(locationId) : {}],
    };
    const zones = await this.prisma.interview.groupBy({ by: ['timezone'], where: visible });
    const upcoming: Prisma.InterviewWhereInput = { AND: [visible, upcomingAt(now)] };
    // An empty OR matches nothing, which is right: no timezone means no interviews.
    const startsBefore = (end: 'dayEnd' | 'weekEnd'): Prisma.InterviewWhereInput => ({
      AND: [upcoming, { OR: zones.map(({ timezone }) => ({ timezone, startsAt: { lt: windows(timezone)[end] } })) }],
    });
    const [today, thisWeek, upcomingCount, awaitingOutcome, completed] = await this.prisma.$transaction([
      this.prisma.interview.count({ where: startsBefore('dayEnd') }),
      this.prisma.interview.count({ where: startsBefore('weekEnd') }),
      this.prisma.interview.count({ where: upcoming }),
      this.prisma.interview.count({ where: { AND: [visible, awaitingAt(now)] } }),
      this.prisma.interview.count({ where: { AND: [visible, { status: 'COMPLETED' }] } }),
    ]);
    return { today, thisWeek, upcoming: upcomingCount, awaitingOutcome, completed };
  }

  findVisible(id: string, scope: HiringScope) {
    return this.prisma.interview.findFirst({
      where: { AND: [{ id }, { application: applicationInScope(scope) }] },
      select: INTERVIEW,
    });
  }

  /** The application to schedule for, if the caller may see it (BR-HIR-022). */
  application(id: string, scope: HiringScope) {
    return this.prisma.application.findFirst({
      where: { AND: [{ id }, applicationInScope(scope)] },
      select: FOR_SCHEDULING,
    });
  }

  /** How many of these employees are active (panel members must be). */
  countActive(ids: readonly string[]) {
    return this.prisma.employee.count({ where: { id: { in: [...ids] }, employmentStatus: 'ACTIVE' } });
  }

  /** BR-HIR-010: panelists among `ids` with a SCHEDULED interview overlapping [start, end). Names only — never which
      candidate or job the other interview is for. */
  async clashes(ids: readonly string[], start: Date, end: Date, excludeId?: string) {
    const rows = await this.prisma.interviewPanelMember.findMany({
      where: {
        employeeId: { in: [...ids] },
        interview: {
          status: 'SCHEDULED',
          startsAt: { lt: end },
          endsAt: { gt: start },
          ...(excludeId && { id: { not: excludeId } }),
        },
      },
      select: { employee: PERSON },
      distinct: ['employeeId'],
      orderBy: { employeeId: 'asc' },
    });
    return rows.map((r) => r.employee);
  }

  /* ---------------------------------------------------------------- self-service */

  /** Interviews the employee is on the panel for (My interviews). */
  forPanelist(employeeId: string) {
    return this.prisma.interview.findMany({
      where: { panel: { some: { employeeId } } },
      select: INTERVIEW,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take: 500,
    });
  }

  /** BR-HIR-049/053: the CV file of a candidate the employee interviews (found only through panel membership, as
      candidateForPanelist); null when they are not on any interview of the candidate. */
  cvForPanelist(id: string, employeeId: string) {
    return this.prisma.candidate.findFirst({
      where: { id, removedAt: null, applications: { some: panelAccess(employeeId, new Date()).onPanel } },
      select: { cvFile: true },
    });
  }

  /** BR-HIR-049: a candidate the employee interviews (on the panel of any of their interviews), read-only. Only the
      applications and interviews the employee is on; no contact details, salary, source, notes or stage history. */
  candidateForPanelist(id: string, employeeId: string) {
    const { mine, onPanel } = panelAccess(employeeId, new Date());
    return this.prisma.candidate.findFirst({
      where: { id, removedAt: null, applications: { some: onPanel } },
      select: {
        id: true,
        name: true,
        location: { select: { id: true, name: true } },
        currentTitle: true,
        currentCompany: true,
        currentCity: true,
        experienceYears: true,
        noticeDays: true,
        visaStatus: true,
        cvName: true,
        cvFile: { select: { id: true, originalName: true, contentType: true, sizeBytes: true, createdAt: true } },
        links: true,
        tags: true,
        applications: {
          where: onPanel,
          select: {
            id: true,
            stage: true,
            exit: true,
            appliedAt: true,
            job: { select: { code: true, requisition: { select: { title: true } } } },
            interviews: {
              where: mine,
              select: {
                id: true,
                round: true,
                startsAt: true,
                endsAt: true,
                durationMin: true,
                timezone: true,
                mode: true,
                status: true,
              },
              orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
            },
          },
          orderBy: [{ appliedAt: 'desc' }, { id: 'asc' }],
        },
      },
    });
  }

  /** The employee's referrals: candidate name and, per application, job title, applied date and where it stands. */
  referralsOf(employeeId: string) {
    return this.prisma.candidate.findMany({
      where: { referrerId: employeeId },
      select: {
        name: true,
        applications: {
          select: {
            id: true,
            stage: true,
            exit: true,
            appliedAt: true,
            job: { select: { requisition: { select: { title: true } } } },
          },
          orderBy: { appliedAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
  }

  /** Open jobs that take referrals, for "Roles you can refer for": the newest 200 that may still be open. A day of
      margin covers every location's "today"; the service applies each location's own date. */
  referralJobs(now = new Date()) {
    return this.prisma.job.findMany({
      where: {
        status: 'OPEN',
        referralEligible: true,
        closingDate: { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)) },
      },
      select: {
        id: true,
        code: true,
        closingDate: true,
        requisition: {
          select: {
            title: true,
            department: { select: { name: true } },
            location: { select: { id: true, name: true, timezone: true } },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
  }

  /* ---------------------------------------------------------------- writes */

  /** BR-HIR-010: a new interview with its panel; `move` advances the candidate in the same transaction. */
  schedule(
    application: SchedulingApplication,
    data: InterviewData & { round: InterviewRound; timezone: string; notes: string },
    panelIds: readonly string[],
    move: PipelineChange | null,
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { id } = await tx.interview.create({
        data: {
          ...data,
          applicationId: application.id,
          scheduledById: actor.id!,
          panel: { createMany: { data: panelIds.map((employeeId) => ({ employeeId })) } },
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'interview.scheduled',
          entityId: id,
          after: { applicationId: application.id, round: data.round, ...auditable(data, panelIds) },
        },
        tx,
      );
      if (move) await this.applications.applyChange(tx, application, move, 'application.moved', actor);
      return tx.interview.findUniqueOrThrow({ where: { id }, select: INTERVIEW });
    });
  }

  reschedule(before: InterviewRecord, data: InterviewData, panelIds: readonly string[], actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      await this.guardedUpdate(tx, before, { ...data, rescheduleCount: { increment: 1 } });
      await tx.interviewPanelMember.deleteMany({ where: { interviewId: before.id } });
      await tx.interviewPanelMember.createMany({
        data: panelIds.map((employeeId) => ({ interviewId: before.id, employeeId })),
      });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'interview.rescheduled',
          entityId: before.id,
          before: auditable(
            before,
            before.panel.map((p) => p.employee.id),
          ),
          after: auditable(data, panelIds),
        },
        tx,
      );
      return tx.interview.findUniqueOrThrow({ where: { id: before.id }, select: INTERVIEW });
    });
  }

  /** Completes or cancels; `also` runs in the same transaction after the change (Q28: the candidate feedback request). */
  setStatus(
    before: InterviewRecord,
    status: InterviewStatus,
    actor: AuditActor,
    also?: (tx: Prisma.TransactionClient) => Promise<void>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.guardedUpdate(tx, before, { status });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: status === 'COMPLETED' ? 'interview.completed' : 'interview.cancelled',
          entityId: before.id,
          before: { status: before.status },
          after: { status },
        },
        tx,
      );
      if (also) await also(tx);
      return tx.interview.findUniqueOrThrow({ where: { id: before.id }, select: INTERVIEW });
    });
  }

  private async guardedUpdate(
    tx: Prisma.TransactionClient,
    before: InterviewRecord,
    data: Prisma.InterviewUncheckedUpdateManyInput,
  ) {
    const { count } = await tx.interview.updateMany({ where: { id: before.id, updatedAt: before.updatedAt }, data });
    if (count === 0) {
      throw conflict('interview.changed', 'This interview was changed by someone else. Reload it and try again.');
    }
  }
}

/** Audit copy: times, mode, panel ids and whether there is a link. Notes and the link itself stay out (they may hold
    personal details or meeting passcodes). */
function auditable(d: InterviewData, panelIds: readonly string[]): Prisma.InputJsonObject {
  return {
    startsAt: d.startsAt.toISOString(),
    durationMin: d.durationMin,
    mode: d.mode,
    hasLink: d.link !== '',
    panelIds: [...panelIds],
  };
}

export type PanelCandidateRecord = NonNullable<Awaited<ReturnType<InterviewsRepository['candidateForPanelist']>>>;
