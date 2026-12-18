import { Injectable } from '@nestjs/common';
import type { FeedbackRound } from '../domain/candidate-feedback-form.js';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { JobStatus, MailStatus, Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';
import { nextUtcDay } from '../../../shared/time/calendar-day.js';
import type { HiringScope } from '../domain/job-scope.js';
import { followRecruiter } from '../domain/mail-values.js';
import { RECRUITER_TITLE, TA_MANAGER_TITLE } from '../domain/recruiter.rules.js';
import { jobInScope } from './job-scope.where.js';
import { PERSON } from './requisitions.repository.js';

export interface JobData {
  requisitionId: string;
  designationId: string | null;
  description: string;
  skills: string[];
  expMin: number;
  expMax: number;
  qualifications: string;
  referralEligible: boolean;
  listed: boolean;
  closingDate: Date;
  /** A handed-over job starts with its TA Manager (BR-HIR-073); null only on jobs saved before that rule. */
  recruiterId: string | null;
  taManagerId: string | null;
  status: JobStatus;
  /** BR-HIR-059: null = no candidate feedback; the rounds that ask, in interview order. */
  candidateFeedbackFormId: string | null;
  candidateFeedbackRounds: FeedbackRound[];
}

export interface JobFilter {
  status?: JobStatus;
  locationId?: string;
  recruiterId?: string;
  /** Jobs with no recruiter: none since BR-HIR-073 (the TA Manager is the default); kept for the API. */
  awaitingRecruiter?: boolean;
}

const JOB = {
  id: true,
  code: true,
  status: true,
  filled: true,
  description: true,
  skills: true,
  expMin: true,
  expMax: true,
  qualifications: true,
  referralEligible: true,
  listed: true,
  closingDate: true,
  candidateFeedbackForm: { select: { id: true, name: true, archivedAt: true } },
  candidateFeedbackRounds: true,
  createdAt: true,
  updatedAt: true,
  designation: { select: { id: true, title: true } },
  recruiter: PERSON,
  taManager: PERSON,
  createdBy: PERSON,
  panel: { select: { employee: PERSON }, orderBy: { employee: { fullName: 'asc' } } },
  // Candidate counts for the jobs list: every application, and the active ones (not exited, not hired — frontend
  // `isActiveApp`). One application per candidate and job, so these count candidates.
  _count: { select: { applications: true } },
  applications: { where: { exit: null, stage: { not: 'HIRED' } }, select: { id: true } },
  // Read from the requisition: it cannot change once approved.
  requisition: {
    select: {
      id: true,
      code: true,
      title: true,
      positions: true,
      employmentType: true,
      budgetMin: true,
      budgetMax: true,
      currency: true,
      company: { select: { id: true, name: true } },
      department: { select: { id: true, name: true } },
      // The timezone decides when the closing date has passed (BR-HIR-051); never returned.
      location: { select: { id: true, name: true, timezone: true } },
      hiringManager: PERSON,
    },
  },
} as const satisfies Prisma.JobSelect;

const JOB_DETAIL = {
  ...JOB,
  events: { select: { id: true, at: true, actorLabel: true, text: true }, orderBy: { at: 'asc' } },
} as const satisfies Prisma.JobSelect;

export type JobRecord = Prisma.JobGetPayload<{ select: typeof JOB }>;
export type JobDetailRecord = Prisma.JobGetPayload<{ select: typeof JOB_DETAIL }>;

const AUDIT = { module: 'Hiring', entityType: 'job' } as const;

/** D7 / BR-HIR-051: no offer out with a candidate — accepting it needs the job open. */
export const NO_OFFER_OUT = {
  applications: { none: { offer: { is: { status: 'SENT' } } } },
} satisfies Prisma.JobWhereInput;

/* The only place the hiring module touches Prisma for jobs. Reads are narrowed to the caller's jobs unless they have
   full hiring access (BR-HIR-022). Every change writes a History event (shown to users)
   and an audit row (append-only trail) in the same transaction, guarded against concurrent edits. */
@Injectable()
export class JobsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(scope: HiringScope, filter: JobFilter, page: number, pageSize: number) {
    const where: Prisma.JobWhereInput = {
      AND: [
        jobInScope(scope),
        {
          ...(filter.status && { status: filter.status }),
          ...(filter.recruiterId && { recruiterId: filter.recruiterId }),
          ...(filter.awaitingRecruiter && { recruiterId: null }),
          ...(filter.locationId && { requisition: { locationId: filter.locationId } }),
        },
      ],
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.job.findMany({
        where,
        select: JOB,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.job.count({ where }),
    ]);
    return { items, total };
  }

  /** A job the caller may see (BR-HIR-022), or null. */
  findVisible(id: string, scope: HiringScope) {
    return this.prisma.job.findFirst({ where: { AND: [{ id }, jobInScope(scope)] }, select: JOB_DETAIL });
  }

  /** The requisition a job would be created from. */
  requisition(id: string) {
    return this.prisma.requisition.findUnique({
      where: { id },
      select: {
        id: true,
        code: true,
        status: true,
        departmentId: true,
        designationId: true,
        job: { select: { id: true } },
      },
    });
  }

  designation(id: string) {
    return this.prisma.designation.findUnique({ where: { id }, select: { id: true, departmentId: true } });
  }

  /** BR-HIR-021: the Talent Acquisition Manager — the active employee with that designation (frontend
      `talentManager`). With more than one, the longest-serving, so the choice is stable. */
  talentManager() {
    return this.prisma.employee.findFirst({
      where: { employmentStatus: 'ACTIVE', designation: { title: TA_MANAGER_TITLE } },
      select: PERSON.select,
      orderBy: [{ dateOfJoining: 'asc' }, { employeeCode: 'asc' }],
    });
  }

  /** The Talent Acquisition team: active Recruiters and TA Managers, by designation (frontend `recruiterPool`). */
  recruiterPool() {
    return this.prisma.employee.findMany({
      where: { employmentStatus: 'ACTIVE', designation: { title: { in: [RECRUITER_TITLE, TA_MANAGER_TITLE] } } },
      select: { ...PERSON.select, designation: { select: { title: true } } },
      orderBy: { fullName: 'asc' },
    });
  }

  /** Active employees with their designation, by name — for the interview panel and recruiter pickers. */
  activePeople() {
    return this.prisma.employee.findMany({
      where: { employmentStatus: 'ACTIVE' },
      select: { ...PERSON.select, designation: { select: { title: true } } },
      orderBy: [{ fullName: 'asc' }, { employeeCode: 'asc' }],
      take: 2000,
    });
  }

  /** An employee's designation title (null without one or when unknown). */
  async designationOf(employeeId: string): Promise<string | null> {
    const e = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      select: { designation: { select: { title: true } } },
    });
    return e?.designation?.title ?? null;
  }

  /** An ACTIVE employee who could be chosen as a recruiter, with their designation, or null. */
  activeEmployee(id: string) {
    return this.prisma.employee.findFirst({
      where: { id, employmentStatus: 'ACTIVE' },
      select: { id: true, fullName: true, designation: { select: { title: true } } },
    });
  }

  /** Of the given ids, those that are ACTIVE employees (recruiter and panel must be). */
  async activeEmployees(ids: string[]): Promise<Map<string, string>> {
    const rows = await this.prisma.employee.findMany({
      where: { id: { in: ids }, employmentStatus: 'ACTIVE' },
      select: { id: true, fullName: true },
    });
    return new Map(rows.map((r) => [r.id, r.fullName]));
  }

  /** Creates the job with its History lines (oldest first) and audit rows. `handedOver`: the job went to the TA Manager,
      who recruits it until they choose another — audited too (BR-HIR-021/073). */
  create(data: JobData, panelIds: string[], history: string[], actor: AuditActor, handedOver = false) {
    return this.prisma.$transaction(async (tx) => {
      const { id, code } = await tx.job.create({
        data: { ...data, createdById: actor.id!, panel: { create: panelIds.map((employeeId) => ({ employeeId })) } },
        select: { id: true, code: true },
      });
      // One millisecond apart, so the History tab keeps their order.
      const now = Date.now();
      await tx.jobEvent.createMany({
        data: history.map((text, i) => ({
          jobId: id,
          actorId: actor.id,
          actorLabel: actor.label,
          text,
          at: new Date(now + i),
        })),
      });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'job.created',
          entityId: id,
          after: { code, ...data, closingDate: data.closingDate.toISOString().slice(0, 10), panelIds },
        },
        tx,
      );
      if (handedOver) {
        await this.audit.record(
          {
            ...AUDIT,
            actor,
            action: 'job.handed_over',
            entityId: id,
            after: { taManagerId: data.taManagerId, recruiterId: data.recruiterId },
          },
          tx,
        );
      }
      return tx.job.findUniqueOrThrow({ where: { id }, select: JOB_DETAIL });
    });
  }

  /** Applies a change, appends its History line and its audit row. `panelIds`: the new interview panel (BR-HIR-048). */
  /** BR-HIR-051, the hourly closing run (system, no caller scope): OPEN / ON_HOLD jobs whose closing date may have
      passed in some location (a day of margin; the service applies each location's own date). A job with an offer
      still out with a candidate (SENT) is left open — accepting needs an open job (D7); it closes on a later run. */
  dueForClosing(now: Date, take = 200) {
    return this.prisma.job.findMany({
      where: {
        status: { in: ['OPEN', 'ON_HOLD'] },
        closingDate: { lt: nextUtcDay(now) },
        ...NO_OFFER_OUT,
      },
      select: JOB_DETAIL,
      orderBy: [{ closingDate: 'asc' }, { id: 'asc' }],
      take,
    });
  }

  change(
    before: JobDetailRecord,
    data: Prisma.JobUncheckedUpdateManyInput,
    history: string,
    audit: { action: string; before: Prisma.InputJsonObject; after: Prisma.InputJsonObject },
    actor: AuditActor,
    panelIds?: string[],
    /** Extra conditions checked in the same statement as the write (e.g. the auto-close's "no offer out"). */
    guard: Prisma.JobWhereInput = {},
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.job.updateMany({
        where: { ...guard, id: before.id, updatedAt: before.updatedAt },
        data,
      });
      if (count === 0) throw conflict('job.changed', 'This job was changed by someone else. Reload it and try again.');
      if (panelIds) {
        await tx.jobPanelMember.deleteMany({ where: { jobId: before.id } });
        await tx.jobPanelMember.createMany({ data: panelIds.map((employeeId) => ({ jobId: before.id, employeeId })) });
      }
      await tx.jobEvent.create({
        data: { jobId: before.id, actorId: actor.id, actorLabel: actor.label, text: history },
      });
      await this.audit.record({ ...AUDIT, actor, entityId: before.id, ...audit }, tx);
      return tx.job.findUniqueOrThrow({ where: { id: before.id }, select: JOB_DETAIL });
    });
  }

  /** BR-HIR-021 / BR-HIR-074: a new recruiter, in one transaction with the waiting emails about the job's applications.
      Drafts and failed emails (waiting for HR) follow the change (`followRecruiter`); a queued email is with the send
      job and is left as it is. Each email is guarded by its own updatedAt, so an edit HR saves meanwhile wins. The
      audit row counts the emails changed, never their text. */
  changeRecruiter(
    before: JobDetailRecord,
    next: { id: string; fullName: string },
    history: string,
    action: string,
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.job.updateMany({
        where: { id: before.id, updatedAt: before.updatedAt },
        data: { recruiterId: next.id },
      });
      if (count === 0) throw conflict('job.changed', 'This job was changed by someone else. Reload it and try again.');
      const waiting = { in: ['DRAFT', 'FAILED'] as MailStatus[] };
      const emails = await tx.mailMessage.findMany({
        where: { application: { jobId: before.id }, status: waiting },
        select: { id: true, subject: true, body: true, missing: true, updatedAt: true },
      });
      let waitingEmailsUpdated = 0;
      for (const m of emails) {
        const text = followRecruiter(m, before.recruiter?.fullName ?? null, next.fullName);
        if (!text) continue;
        const done = await tx.mailMessage.updateMany({
          where: { id: m.id, status: waiting, updatedAt: m.updatedAt },
          data: text,
        });
        waitingEmailsUpdated += done.count;
      }
      await tx.jobEvent.create({
        data: { jobId: before.id, actorId: actor.id, actorLabel: actor.label, text: history },
      });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          entityId: before.id,
          action,
          before: { recruiterId: before.recruiter?.id ?? null },
          after: { recruiterId: next.id, waitingEmailsUpdated },
        },
        tx,
      );
      return tx.job.findUniqueOrThrow({ where: { id: before.id }, select: JOB_DETAIL });
    });
  }
}
