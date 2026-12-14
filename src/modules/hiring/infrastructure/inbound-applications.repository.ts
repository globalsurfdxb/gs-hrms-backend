import { Injectable } from '@nestjs/common';
import type { CandidateSource, Prisma, StoredFile } from '../../../generated/prisma/client.js';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';

/* Applications from the public careers page (job distribution B2a, BR-HIR-068). The row, its CV's stored_files row and
   the audit row commit together. The audit keeps the IP and ids, never the name, email, phone or message. */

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

@Injectable()
export class InboundApplicationsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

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
