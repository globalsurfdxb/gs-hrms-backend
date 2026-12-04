import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { ApplicationFact, JobFact } from '../domain/hiring-reports.js';
import type { HiringScope } from '../domain/job-scope.js';
import { applicationInScope, jobInScope } from './job-scope.where.js';

/* The facts behind the hiring dashboard and reports (step 9a). Read-only. Scope (BR-HIR-022) and location are in
   every query (security rule 8); the figures are worked out in domain/hiring-reports.ts. Only the fields the figures
   need are read — no contact details, salary or offer amounts. */

const PERSON = { select: { id: true, employeeCode: true, fullName: true } } as const;

const inLocation = (locationId?: string): Prisma.JobWhereInput => (locationId ? { requisition: { locationId } } : {});

@Injectable()
export class HiringReportsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Jobs in scope and location, every status but DRAFT (not yet published). */
  async jobs(scope: HiringScope, locationId?: string): Promise<JobFact[]> {
    const rows = await this.prisma.job.findMany({
      where: { AND: [jobInScope(scope), inLocation(locationId), { status: { not: 'DRAFT' } }] },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        code: true,
        status: true,
        filled: true,
        createdAt: true,
        recruiter: PERSON,
        requisition: {
          select: {
            title: true,
            positions: true,
            department: { select: { name: true } },
            location: { select: { timezone: true } },
            hiringManager: PERSON,
          },
        },
      },
    });
    return rows.map((j) => ({
      id: j.id,
      code: j.code,
      title: j.requisition.title,
      status: j.status,
      positions: j.requisition.positions,
      filled: j.filled,
      createdAt: j.createdAt,
      department: j.requisition.department.name,
      timezone: j.requisition.location.timezone,
      recruiter: j.recruiter,
      hiringManager: j.requisition.hiringManager,
    }));
  }

  /** Applications on those jobs, with the stages their history entered and the offer's dates and status. */
  async applications(scope: HiringScope, locationId?: string): Promise<ApplicationFact[]> {
    const rows = await this.prisma.application.findMany({
      where: {
        AND: [applicationInScope(scope), { job: { AND: [inLocation(locationId), { status: { not: 'DRAFT' } }] } }],
      },
      orderBy: { appliedAt: 'asc' },
      select: {
        id: true,
        jobId: true,
        stage: true,
        exit: true,
        exitReason: true,
        appliedAt: true,
        candidate: { select: { id: true, name: true, source: true } },
        history: { select: { to: true } },
        interviews: { where: { status: 'SCHEDULED' }, select: { id: true }, take: 1 },
        offer: {
          select: {
            id: true,
            code: true,
            status: true,
            expiryDate: true,
            joiningDate: true,
            respondedAt: true,
            employeeId: true,
          },
        },
      },
    });
    return rows.map((a) => ({
      id: a.id,
      jobId: a.jobId,
      candidateId: a.candidate.id,
      candidateName: a.candidate.name,
      source: a.candidate.source,
      stage: a.stage,
      exit: a.exit,
      exitReason: a.exitReason,
      appliedAt: a.appliedAt,
      reached: [...new Set(a.history.map((h) => h.to))],
      interviewBooked: a.interviews.length > 0,
      offer: a.offer,
    }));
  }

  /** The latest stage changes (not the first "applied" line) on applications in scope. */
  recentActivity(scope: HiringScope, locationId: string | undefined, take: number) {
    return this.prisma.stageChange.findMany({
      where: {
        from: { not: null },
        application: { AND: [applicationInScope(scope), { job: inLocation(locationId) }] },
      },
      orderBy: [{ at: 'desc' }, { id: 'desc' }],
      take,
      select: {
        id: true,
        at: true,
        actorLabel: true,
        from: true,
        to: true,
        application: {
          select: {
            id: true,
            stage: true,
            exit: true,
            candidate: { select: { id: true, name: true } },
            job: { select: { id: true, code: true, requisition: { select: { title: true } } } },
          },
        },
      },
    });
  }

  /** An export of the report is audited (exports are watched for bulk access). Nothing is changed, so no transaction. */
  async recordExport(
    actor: AuditActor,
    filters: { locationId: string | null; recruiterId: string | null },
    rows: number,
    ip?: string,
  ) {
    await this.audit.record({
      module: 'Hiring',
      entityType: 'hiring_report',
      actor,
      action: 'hiring.report_exported',
      after: { ...filters, rows },
      ip,
    });
  }
}
