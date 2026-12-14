import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma, StoredFile } from '../../../generated/prisma/client.js';
import { closeFeedbackForRemoval } from './candidate-feedback-requests.repository.js';
import { ENDED_EXITS, REMOVED_NAME, removedEmail, type RemovalState } from '../domain/candidate-retention.js';

type Tx = Prisma.TransactionClient;

/** A sent letter must keep some text (offers_sent_has_letter_chk): it is replaced, not cleared. */
const REMOVED_LETTER = '<p>This letter was removed with the candidate’s personal data (retention).</p>';

/** Q10: no activity since `cutoff` and every application ended without a hire (rejected or withdrawn). A candidate
    with no application (talent pool) is due 12 months after they were added or last noted. */
export function retentionDueWhere(cutoff: Date): Prisma.CandidateWhereInput {
  return {
    removedAt: null,
    createdAt: { lt: cutoff },
    notes: { none: { at: { gte: cutoff } } },
    applications: { every: { exit: { not: null, in: [...ENDED_EXITS] }, history: { none: { at: { gte: cutoff } } } } },
  };
}

export type RemovalReason = 'retention' | 'request';

/* Q10 (decided 2026-12-11): removing a candidate's personal data. One candidate per transaction, under the candidate
   row lock, re-checked there. The row stays as "Removed candidate" so applications, offers and job history still
   count; what identifies the person, or was written about them, is cleared:
   - candidate: name, email (a unique `.invalid` address), phone, city, company, title, salaries, visa, CV, links, tags;
   - notes and stage-change notes blanked (the triggers allow only that), application exit notes, interview notes;
   - pre-offer documents: the referee's details, the decline reason, HR's item notes, any file not yet purged;
   - offers: the e-signature, the letter (replaced by a short note), the candidate's answer notes, any live link;
   - emails to them: recipient, subject and body; one still waiting is skipped;
   - candidate feedback (BR-HIR-065): open requests close (link cleared), remarks are blanked; the choices stay.
   Kept: ids, stages, dates, the exit reason category, the source / referrer / agency, offer amounts — not personal
   data once the person cannot be identified — and the audit log (append-only). */
@Injectable()
export class CandidateRetentionRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Candidates due for removal (ids only), oldest first. */
  async due(cutoff: Date, take: number): Promise<string[]> {
    const rows = await this.prisma.candidate.findMany({
      where: retentionDueWhere(cutoff),
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take,
    });
    return rows.map((r) => r.id);
  }

  /** Removes one candidate's data if `where` still matches under the row lock and `check` passes. Returns false when
      it no longer matches (e.g. added to a new job since the read). Files (CV, leftover pre-offer files) go through
      `remove` — their rows and bytes — inside the transaction. */
  remove(
    id: string,
    where: Prisma.CandidateWhereInput,
    check: (c: RemovalState) => void,
    removeFile: (tx: Tx, file: StoredFile) => Promise<void>,
    reason: RemovalReason,
    actor: AuditActor,
  ): Promise<boolean> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM candidates WHERE id = ${id}::uuid FOR UPDATE`;
        const c = await tx.candidate.findFirst({
          where: { AND: [{ id }, where] },
          select: {
            id: true,
            removedAt: true,
            cvFile: true,
            applications: { select: { id: true, stage: true, exit: true } },
          },
        });
        if (!c) return false;
        check(c);
        const apps = c.applications.map((a) => a.id);
        const inApps = { applicationId: { in: apps } };

        await tx.candidate.update({
          where: { id },
          data: {
            name: REMOVED_NAME,
            email: removedEmail(id),
            phone: '',
            phoneKey: '',
            currentCity: '',
            currentCompany: '',
            currentTitle: '',
            currentSalary: null,
            expectedSalary: null,
            visaStatus: '',
            cvName: null,
            cvFileId: null,
            links: '',
            tags: [],
            removedAt: new Date(),
          },
        });
        const notes = await tx.candidateNote.updateMany({
          where: { candidateId: id, text: { not: '' } },
          data: { text: '' },
        });
        await tx.stageChange.updateMany({ where: { ...inApps, note: { not: null } }, data: { note: null } });
        await tx.application.updateMany({ where: { candidateId: id }, data: { exitNote: null } });
        await tx.interview.updateMany({ where: inApps, data: { notes: '' } });

        await tx.docRequest.updateMany({
          where: inApps,
          data: {
            refName: null,
            refDesignation: null,
            refPhone: null,
            refNote: null,
            declineReason: null,
            linkTokenHash: null,
            linkIssuedAt: null,
          },
        });
        await tx.docItem.updateMany({ where: { request: inApps }, data: { note: null } });
        // Normally gone already (purged 90 days after the application ended); a file an employee owns is never touched.
        const leftovers = await tx.docFile.findMany({
          where: { item: { request: inApps }, file: { ownerEmployeeId: null } },
          select: { file: true },
        });
        for (const d of leftovers) await removeFile(tx, d.file);
        if (leftovers.length) {
          await tx.docRequest.updateMany({
            where: { ...inApps, filesPurgedAt: null },
            data: { filesPurgedAt: new Date() },
          });
        }

        await tx.offer.updateMany({
          where: inApps,
          data: {
            signature: null,
            signedName: null,
            signedAt: null,
            responseNote: null,
            declineReason: null,
            linkTokenHash: null,
            linkIssuedAt: null,
          },
        });
        await tx.offer.updateMany({
          where: { ...inApps, letterHtml: { not: null } },
          data: { letterHtml: REMOVED_LETTER },
        });

        await tx.mailMessage.updateMany({
          where: { candidateId: id, status: { in: ['DRAFT', 'QUEUED', 'FAILED'] } },
          data: { status: 'SKIPPED', errorCode: 'candidate.removed' },
        });
        const mails = await tx.mailMessage.updateMany({
          where: { candidateId: id },
          data: {
            toName: REMOVED_NAME,
            toAddress: removedEmail(id),
            cc: [],
            bcc: [],
            subject: '(removed)',
            body: '',
            linksCipher: null,
          },
        });

        const feedbackRemarks = await closeFeedbackForRemoval(tx, apps);

        // B2c (BR-HIR-071): the careers page applications HR accepted into this candidate still hold what was sent
        // (name, email, phone, message) and their own CV — deleted now rather than 30 days after the decision.
        const inbound = await tx.inboundApplication.findMany({
          where: { candidateId: id },
          select: { id: true, cvFile: true },
        });
        if (inbound.length) {
          await tx.inboundApplication.deleteMany({ where: { id: { in: inbound.map((i) => i.id) } } });
          for (const i of inbound) await removeFile(tx, i.cvFile);
        }

        if (c.cvFile) await removeFile(tx, c.cvFile);
        await this.audit.record(
          {
            module: 'Hiring',
            entityType: 'candidate',
            actor,
            action: 'candidate.data_removed',
            entityId: id,
            after: {
              reason,
              applications: apps.length,
              notes: notes.count,
              emails: mails.count,
              feedbackRemarks,
              careersApplications: inbound.length,
              files: leftovers.length + inbound.length + (c.cvFile ? 1 : 0),
            },
          },
          tx,
        );
        return true;
      },
      // File bytes are deleted from storage inside the transaction (core/files `remove`).
      { timeout: 120_000 },
    );
  }
}
