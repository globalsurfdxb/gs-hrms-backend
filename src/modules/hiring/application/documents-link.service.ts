import { Injectable } from '@nestjs/common';
import type { AuditActor } from '../../../core/audit/audit.service.js';
import {
  checkUpload,
  ModuleFilesService,
  type MultipartUpload,
} from '../../../core/files/application/module-files.service.js';
import { AppError, notFound } from '../../../shared/errors/app-error.js';
import type { DeclineDocumentsDto, SaveDocumentsDraftDto } from '../api/dto/documents-link.dto.js';
import { dayOf } from '../../../shared/time/calendar-day.js';
import { DocumentsLinkResponse } from '../api/dto/documents-link.response.js';
import {
  assertCanDecline,
  assertCandidateCanEdit,
  assertItemChangeable,
  assertReferralChangeable,
  assertRoomForFile,
  itemStatusAfterChange,
  linkExpired,
  linkOpen,
  phoneForDraft,
  PREOFFER_FILE_TYPES,
  submitProblems,
} from '../domain/document-link.js';
import {
  DocumentsRepository,
  type DocLinkRecord,
  type DraftChange,
  type LockedDocRequest,
} from '../infrastructure/documents.repository.js';
import { DocumentsNoticeService } from './documents-notice.service.js';
import { MailOutboxService } from './mail-outbox.service.js';
import { hashLinkToken, looksLikeLinkToken } from './offer-link.token.js';

/* The candidate's pre-offer documents link (step 5a-ii, BR-HIR-023, 024, 026; decided Q18 2026-12-10). No sign-in:
   the 256-bit token is the key and only its hash is looked up. Every invalid link — unknown, replaced by a newer one,
   closed (verified, waived, declined), application ended or an offer made — is the same 404. Every change re-checks
   the rules under the request's row lock and is audited with the IP as "Candidate (documents link)".
   Files: PDF, PNG or JPG up to 10 MB, at most five per item, stored through core/files as PREOFFER_DOCUMENT (Dropbox
   for now, no malware scan — an accepted risk, docs/files.md); the candidate never downloads them (D7).
   Submit and decline tell the job's recruiter (D5, `DocumentsNoticeService`), after the transaction. */

const CANDIDATE: AuditActor = { id: null, label: 'Candidate (documents link)' };

const invalid = () =>
  new AppError(
    'docs_link.invalid',
    'This documents link is not valid. It may have been replaced by a newer one or mistyped — please contact the HR team.',
    404,
  );

@Injectable()
export class DocumentsLinkService {
  constructor(
    private readonly documents: DocumentsRepository,
    private readonly files: ModuleFilesService,
    private readonly notice: DocumentsNoticeService,
    private readonly mail: MailOutboxService,
  ) {}

  /** The page. Every open is audited; the first moves REQUESTED to OPENED (HR sees "opened"). */
  async open(token: unknown, ip?: string): Promise<DocumentsLinkResponse> {
    const r = await this.byToken(token);
    await this.documents.recordOpened(r, CANDIDATE, ip);
    return this.view(token);
  }

  /** The candidate's answers: willing, the referral. Only the fields sent change. A verified referral is locked; a
      sent-back one is open for review again once changed. */
  async saveDraft(token: unknown, dto: SaveDocumentsDraftDto, ip?: string): Promise<DocumentsLinkResponse> {
    const r = await this.byToken(token);
    assertCandidateCanEdit(r.status);
    const referral: DraftChange = {};
    if (dto.referralName !== undefined) referral.refName = dto.referralName || null;
    if (dto.referralDesignation !== undefined) referral.refDesignation = dto.referralDesignation || null;
    if (dto.referralPhone !== undefined) referral.refPhone = phoneForDraft(dto.referralPhone);
    const changesReferral = Object.keys(referral).length > 0;
    if (changesReferral) assertReferralChangeable(r.refStatus);
    if (dto.willing !== undefined || changesReferral) {
      await this.documents.saveDraft(
        r.id,
        (l) => {
          assertCandidateCanEdit(l.status);
          const data: DraftChange = { ...referral };
          if (dto.willing !== undefined) data.willingAt = dto.willing ? (l.willingAt ?? new Date()) : null;
          if (changesReferral) {
            assertReferralChangeable(l.refStatus);
            if (l.refStatus === 'REJECTED') data.refStatus = 'PENDING';
          }
          return data;
        },
        CANDIDATE,
        ip,
      );
    }
    return this.view(token);
  }

  /** BR-HIR-023/024: one file on an item. Checked before the bytes are stored, and again under the lock. */
  async addFile(
    token: unknown,
    itemKey: string,
    upload: MultipartUpload | undefined,
    ip?: string,
  ): Promise<DocumentsLinkResponse> {
    const r = await this.byToken(token);
    assertCandidateCanEdit(r.status);
    const item = r.items.find((i) => i.key === itemKey);
    if (!item) throw notFound('document_item');
    assertItemChangeable(item);
    assertRoomForFile(item, item.files.length);
    const checked = checkUpload(upload, PREOFFER_FILE_TYPES);
    const pending = await this.files.put(checked);
    try {
      await this.documents.addFile(
        r.id,
        itemKey,
        (l) => {
          assertCandidateCanEdit(l.status);
          const locked = itemOf(l, itemKey);
          assertItemChangeable(locked);
          assertRoomForFile(locked, locked._count.files);
        },
        (tx) =>
          this.files.record(
            tx,
            pending,
            { purpose: 'PREOFFER_DOCUMENT', ownerEmployeeId: null, uploadedById: null },
            { actor: CANDIDATE, ip },
          ),
        itemStatusAfterChange,
        CANDIDATE,
        ip,
      );
    } catch (error) {
      await this.files.abandon(pending);
      throw error;
    }
    return this.view(token);
  }

  /** The candidate removes one of their files (not on a verified item). */
  async removeFile(token: unknown, fileId: string, ip?: string): Promise<DocumentsLinkResponse> {
    const r = await this.byToken(token);
    await this.documents.removeFile(
      r.id,
      fileId,
      (l, itemKey) => {
        assertCandidateCanEdit(l.status);
        assertItemChangeable(itemOf(l, itemKey));
      },
      (tx, file) => this.files.remove(tx, file, { actor: CANDIDATE, ip }),
      itemStatusAfterChange,
      CANDIDATE,
      ip,
    );
    return this.view(token);
  }

  /** BR-HIR-024: submit — 400 docs_link.incomplete with `details.problems` (in words) when something is missing. */
  async submit(token: unknown, ip?: string): Promise<DocumentsLinkResponse> {
    const r = await this.byToken(token);
    await this.documents.answer(
      r.id,
      (l) => {
        assertCandidateCanEdit(l.status);
        const problems = submitProblems({
          willing: l.willingAt !== null,
          items: l.items.map((i) => ({ ...i, fileCount: i._count.files })),
          referral: { name: l.refName, designation: l.refDesignation, phone: l.refPhone, status: l.refStatus },
        });
        if (problems.length) {
          throw new AppError('docs_link.incomplete', 'Some documents or details are still missing', 400, { problems });
        }
      },
      'SUBMITTED',
      { submittedAt: new Date() },
      {},
      CANDIDATE,
      ip,
    );
    await this.notice.queue(r.id, 'submitted');
    return this.view(token);
  }

  /** BR-HIR-026: decline with an optional reason. Ends the link; does not take the candidate out of the pipeline. */
  async decline(token: unknown, dto: DeclineDocumentsDto, ip?: string): Promise<void> {
    const r = await this.byToken(token);
    const reason = dto.reason?.trim() || null;
    await this.documents.answer(
      r.id,
      (l) => assertCanDecline(l.status),
      'DECLINED',
      { declinedAt: new Date(), declineReason: reason, willingAt: null },
      { reasonGiven: reason !== null },
      CANDIDATE,
      ip,
    );
    // The link is closed: documents emails still waiting for HR would carry it.
    await this.mail.docsLinkClosed(r.application.id, CANDIDATE);
    await this.notice.queue(r.id, 'declined');
  }

  /** 404 docs_link.invalid unless the link works (DocsLinkGuard, before an upload's body is read). */
  async assertLinkOpen(token: unknown): Promise<void> {
    await this.byToken(token);
  }

  /* ---------------------------------------------------------------- helpers */

  private async view(token: unknown): Promise<DocumentsLinkResponse> {
    return DocumentsLinkResponse.from(await this.byToken(token));
  }

  private async byToken(token: unknown): Promise<DocLinkRecord> {
    if (!looksLikeLinkToken(token)) throw invalid();
    const r = await this.documents.findByLinkHash(hashLinkToken(token));
    if (!r) throw invalid();
    const a = r.application;
    if (!linkOpen(r.status, { stage: a.stage, exit: a.exit, hasOffer: a.offer !== null })) throw invalid();
    // L1: 14 days from issue (never before the "send by" day) — then the same "not a valid link".
    const timezone = a.job.requisition.location.timezone;
    if (!r.linkIssuedAt || linkExpired(r.linkIssuedAt, dayOf(r.dueDate), timezone)) throw invalid();
    return r;
  }
}

function itemOf(l: LockedDocRequest, key: string) {
  const item = l.items.find((i) => i.key === key);
  if (!item) throw notFound('document_item');
  return item;
}
