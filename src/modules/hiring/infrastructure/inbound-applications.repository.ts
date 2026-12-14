import { Injectable } from '@nestjs/common';
import type {
  CandidateSource,
  InboundApplicationStatus,
  Prisma,
  StoredFile,
} from '../../../generated/prisma/client.js';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { notFound } from '../../../shared/errors/app-error.js';
import type { HiringScope } from '../domain/job-scope.js';
import { jobInScope } from './job-scope.where.js';

/* Applications from the public careers page (job distribution B2a, BR-HIR-068) and HR's inbox (B2b, BR-HIR-069). The
   row, its CV's stored_files row and the audit row commit together. The audit keeps the IP and ids, never the name,
   email, phone or message. The inbox is scoped through the job (BR-HIR-022) in the query: another job's application is
   a 404. */

export const RECEIVED = 'careers.application_received';

export interface NewInboundApplication {
  jobId: string;
  source: CandidateSource;
  name: string;
  email: string;
  phone: string;
  currentCity: string;
  experienceYears: number;
  noticeDays: number;
  message: string;
  consentAt: Date;
  consentVersion: string;
}

type Tx = Prisma.TransactionClient;

export const INBOUND = {
  id: true,
  source: true,
  name: true,
  email: true,
  phone: true,
  currentCity: true,
  experienceYears: true,
  noticeDays: true,
  message: true,
  consentAt: true,
  status: true,
  candidateId: true,
  applicationId: true,
  decidedAt: true,
  createdAt: true,
  job: { select: { id: true, code: true, status: true, requisition: { select: { title: true } } } },
  cvFile: { select: { id: true, originalName: true, contentType: true, sizeBytes: true, scanStatus: true } },
  decidedBy: { select: { id: true, fullName: true } },
} as const satisfies Prisma.InboundApplicationSelect;

export type InboundRecord = Prisma.InboundApplicationGetPayload<{ select: typeof INBOUND }>;

export interface InboxFilter {
  jobId?: string;
  status: InboundApplicationStatus;
}

/** What accepting did, to record on the application. */
export interface Accepted {
  candidateId: string;
  applicationId: string;
}

@Injectable()
export class InboundApplicationsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /* ---------------------------------------------------------------- the inbox (B2b) */

  async list(scope: HiringScope, f: InboxFilter, page: number, pageSize: number) {
    const where: Prisma.InboundApplicationWhereInput = {
      status: f.status,
      ...(f.jobId ? { jobId: f.jobId } : {}),
      job: jobInScope(scope),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.inboundApplication.findMany({
        where,
        select: INBOUND,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.inboundApplication.count({ where }),
    ]);
    return { items, total };
  }

  findVisible(id: string, scope: HiringScope): Promise<InboundRecord | null> {
    return this.prisma.inboundApplication.findFirst({ where: { id, job: jobInScope(scope) }, select: INBOUND });
  }

  /** The CV's stored file of an application in scope (to download it). */
  cvOf(id: string, scope: HiringScope): Promise<StoredFile | null> {
    return this.prisma.inboundApplication
      .findFirst({ where: { id, job: jobInScope(scope) }, select: { cvFile: true } })
      .then((r) => r?.cvFile ?? null);
  }

  /** Accept (`work` makes the candidate and the application in this transaction) or discard (`work` null), under the
      row lock, re-checking the scope and `check` on the locked row; audited. */
  decide(
    id: string,
    scope: HiringScope,
    check: (row: InboundRecord) => void,
    work: ((tx: Tx, row: InboundRecord) => Promise<Accepted>) | null,
    actor: AuditActor,
  ): Promise<InboundRecord> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM inbound_applications WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.inboundApplication.findFirst({ where: { id, job: jobInScope(scope) }, select: INBOUND });
      if (!row) throw notFound('inbound_application');
      check(row);
      const accepted = work ? await work(tx, row) : null;
      await tx.inboundApplication.update({
        where: { id },
        data: {
          status: accepted ? 'ACCEPTED' : 'DISCARDED',
          candidateId: accepted?.candidateId ?? null,
          applicationId: accepted?.applicationId ?? null,
          decidedById: actor.id,
          decidedAt: new Date(),
        },
      });
      await this.audit.record(
        {
          actor,
          module: 'Hiring',
          action: accepted ? 'careers.application_accepted' : 'careers.application_discarded',
          entityType: 'inbound_application',
          entityId: id,
          before: { status: 'NEW' },
          after: { status: accepted ? 'ACCEPTED' : 'DISCARDED', jobId: row.job.id, ...accepted },
        },
        tx,
      );
      return tx.inboundApplication.findUniqueOrThrow({ where: { id }, select: INBOUND });
    });
  }

  /* ---------------------------------------------------------------- applying (B2a) */

  /** Applications from this email address since `since` (D7, at most 3 a day). */
  countByEmail(email: string, since: Date): Promise<number> {
    return this.prisma.inboundApplication.count({ where: { email, createdAt: { gte: since } } });
  }

  /** Applications received from this IP since `since` (D7, at most 30 an hour) — the IP is only in the audit rows. */
  countFromIp(ip: string, since: Date): Promise<number> {
    return this.prisma.auditLog.count({ where: { action: RECEIVED, ip, at: { gte: since } } });
  }

  /** Stores the application with its CV (`recordCv` writes the stored_files row in the same transaction), audited. */
  receive(
    data: NewInboundApplication,
    recordCv: (tx: Tx) => Promise<StoredFile>,
    actor: AuditActor,
    ip: string | undefined,
  ): Promise<{ id: string; cvFileId: string }> {
    return this.prisma.$transaction(async (tx) => {
      const cv = await recordCv(tx);
      const row = await tx.inboundApplication.create({
        data: { ...data, cvFileId: cv.id },
        select: { id: true, cvFileId: true },
      });
      await this.audit.record(
        {
          actor,
          module: 'Hiring',
          action: RECEIVED,
          entityType: 'inbound_application',
          entityId: row.id,
          after: { jobId: data.jobId, source: data.source, cvFileId: cv.id, consentVersion: data.consentVersion },
          ip,
        },
        tx,
      );
      return row;
    });
  }

  /** An application not stored because a limit was reached (D7): the reason and the job only, for monitoring. */
  recordDropped(jobId: string, reason: 'email_limit' | 'ip_limit', actor: AuditActor, ip: string | undefined) {
    return this.audit.record({
      actor,
      module: 'Hiring',
      action: 'careers.application_dropped',
      entityType: 'job',
      entityId: jobId,
      after: { reason },
      ip,
    });
  }
}
