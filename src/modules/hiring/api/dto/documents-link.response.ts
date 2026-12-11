import { ApiProperty } from '@nestjs/swagger';
import { MAX_FILE_BYTES } from '../../../../core/files/application/module-files.service.js';
import { dayOf } from '../../../../shared/time/calendar-day.js';
import { candidateCanEdit, linkLastDay, MAX_FILES_PER_ITEM, PREOFFER_FILE_TYPES } from '../../domain/document-link.js';
import type { DocLinkRecord } from '../../infrastructure/documents.repository.js';

/* What the candidate's documents page shows (step 5a-ii, frontend app/offer/documents/[token]). Built field by field:
   the candidate sees their own checklist, file names and sizes, HR's notes on what was sent back and their referral.
   Never a download (D7), HR names, the application's stage, other candidates or anything about the offer. */

const STATUSES = ['REQUESTED', 'OPENED', 'SUBMITTED', 'NEEDS_CHANGES'];
const ITEM_STATUSES = ['PENDING', 'RECEIVED', 'VERIFIED', 'REJECTED'];

export class DocumentsLinkFileResponse {
  @ApiProperty({ description: 'To remove it (DELETE /public/documents/files/:fileId)' }) id: string;
  @ApiProperty({ example: 'passport.pdf' }) name: string;
  @ApiProperty({ example: 482133 }) sizeBytes: number;
  @ApiProperty({ example: 'application/pdf' }) contentType: string;
  @ApiProperty() uploadedAt: string;
}

export class DocumentsLinkItemResponse {
  @ApiProperty({ example: 'passport' }) key: string;
  @ApiProperty({ example: 'Passport copy' }) label: string;
  @ApiProperty({ example: 'The photo page and the last page' }) hint: string;
  @ApiProperty({ example: true }) required: boolean;
  @ApiProperty({
    enum: ITEM_STATUSES,
    description:
      'PENDING: no file. RECEIVED: attached. VERIFIED: checked by HR, locked. REJECTED: sent back — see note',
  })
  status: string;
  @ApiProperty({ type: String, nullable: true, description: 'Why HR sent it back' }) note: string | null;
  @ApiProperty({ type: [DocumentsLinkFileResponse] }) files: DocumentsLinkFileResponse[];
}

export class DocumentsLinkReferralResponse {
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ type: String, nullable: true }) designation: string | null;
  @ApiProperty({ type: String, nullable: true, example: '+971501234567' }) phone: string | null;
  @ApiProperty({
    enum: ['PENDING', 'VERIFIED', 'REJECTED'],
    description: 'VERIFIED: checked by HR, locked. REJECTED: sent back — see note; change it to submit again',
  })
  status: string;
  @ApiProperty({ type: String, nullable: true, description: 'Why HR sent it back' }) note: string | null;
}

export class DocumentsLinkLimitsResponse {
  @ApiProperty({ example: MAX_FILES_PER_ITEM }) filesPerItem: number;
  @ApiProperty({ example: MAX_FILE_BYTES }) fileBytes: number;
  @ApiProperty({ example: [...PREOFFER_FILE_TYPES] }) types: string[];
}

export class DocumentsLinkResponse {
  @ApiProperty({
    enum: STATUSES,
    description:
      'REQUESTED / OPENED: fill in and submit. NEEDS_CHANGES: replace what was sent back, then submit again. ' +
      'SUBMITTED: read-only while HR reviews (decline is still possible)',
  })
  status: string;
  @ApiProperty({ description: 'Answers and files may change (not while SUBMITTED)' }) canEdit: boolean;
  @ApiProperty({ example: 'Hamza' }) firstName: string;
  @ApiProperty({ example: 'Network Engineer' }) jobTitle: string;
  @ApiProperty({ example: 'Global Surf IT LLC' }) company: string;
  @ApiProperty({ example: 'Dubai' }) location: string;
  @ApiProperty({ example: '2026-12-15', description: '"Send by" date — shown only' }) dueDate: string;
  @ApiProperty({ example: '2026-12-24', description: 'L1: the last day this link works (location calendar)' })
  linkLastDay: string;
  @ApiProperty({ description: 'Confirmed willing to share the documents' }) willing: boolean;
  @ApiProperty({ type: String, nullable: true }) submittedAt: string | null;
  @ApiProperty({ type: [DocumentsLinkItemResponse] }) items: DocumentsLinkItemResponse[];
  @ApiProperty({ type: DocumentsLinkReferralResponse, description: 'The background-verification referral' })
  referral: DocumentsLinkReferralResponse;
  @ApiProperty({ type: DocumentsLinkLimitsResponse }) limits: DocumentsLinkLimitsResponse;

  static from(this: void, r: DocLinkRecord): DocumentsLinkResponse {
    const req = r.application.job.requisition;
    return {
      status: r.status,
      canEdit: candidateCanEdit(r.status),
      firstName: r.application.candidate.name.trim().split(/\s+/)[0] ?? '',
      jobTitle: req.title,
      company: req.company.name,
      location: req.location.name,
      dueDate: dayOf(r.dueDate),
      // An open link always has an issue date (DocumentsLinkService.byToken).
      linkLastDay: linkLastDay(r.linkIssuedAt ?? new Date(), dayOf(r.dueDate), req.location.timezone),
      willing: r.willingAt !== null,
      submittedAt: r.submittedAt?.toISOString() ?? null,
      items: r.items.map((i) => ({
        key: i.key,
        label: i.label,
        hint: i.hint,
        required: i.required,
        status: i.status,
        note: i.note,
        files: i.files.map((f) => ({
          id: f.file.id,
          name: f.file.originalName,
          sizeBytes: f.file.sizeBytes,
          contentType: f.file.contentType,
          uploadedAt: f.createdAt.toISOString(),
        })),
      })),
      referral: {
        name: r.refName,
        designation: r.refDesignation,
        phone: r.refPhone,
        status: r.refStatus,
        note: r.refStatus === 'VERIFIED' ? null : r.refNote,
      },
      limits: { filesPerItem: MAX_FILES_PER_ITEM, fileBytes: MAX_FILE_BYTES, types: [...PREOFFER_FILE_TYPES] },
    };
  }
}
