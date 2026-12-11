import { ApiProperty } from '@nestjs/swagger';
import { dayOf } from '../../../../shared/time/calendar-day.js';
import { linkExpired, linkLastDay } from '../../domain/document-link.js';
import type { DocSlot } from '../../domain/document.rules.js';
import type { DocRequestRecord } from '../../infrastructure/documents.repository.js';
import { PersonRefResponse, person } from './common.response.js';
import { StageMailResponse } from './mail.response.js';

/* Explicit response shapes for pre-offer documents (steps 5a-i, 5a-ii). Enums are returned as stored (UPPER_SNAKE).
   The referral phone is a referee's work contact, shown to whoever may see the request (D6). */

const REQUEST_STATUSES = ['REQUESTED', 'OPENED', 'SUBMITTED', 'NEEDS_CHANGES', 'VERIFIED', 'DECLINED', 'WAIVED'];
const ITEM_STATUSES = ['PENDING', 'RECEIVED', 'VERIFIED', 'REJECTED'];
const REFERRAL_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'];

export class DocFileResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'passport.pdf' }) name: string;
  @ApiProperty({ example: 482133 }) sizeBytes: number;
  @ApiProperty({ example: 'application/pdf' }) contentType: string;
  @ApiProperty() uploadedAt: string;
}

export class DocChecklistItemResponse {
  @ApiProperty({ example: 'passport' }) key: string;
  @ApiProperty({ example: 'Passport copy' }) label: string;
  @ApiProperty({ example: 'The photo page and the last page' }) hint: string;
  @ApiProperty({ example: true }) required: boolean;
}

export class DocVerifiedResponse {
  @ApiProperty({ type: PersonRefResponse }) by: PersonRefResponse;
  @ApiProperty() at: string;
}

export class DocItemResponse extends DocChecklistItemResponse {
  @ApiProperty({ enum: ITEM_STATUSES, example: 'PENDING' }) status: string;
  @ApiProperty({ type: String, nullable: true, description: 'Why HR sent it back (step 5a-ii)' }) note: string | null;
  @ApiProperty({
    type: [DocFileResponse],
    description: 'What the candidate attached — download: GET /hiring/applications/:id/documents/files/:fileId',
  })
  files: DocFileResponse[];
  @ApiProperty({ type: DocVerifiedResponse, nullable: true, description: 'Who verified it and when' })
  verified: DocVerifiedResponse | null;
}

export class DocReferralResponse {
  @ApiProperty({ type: String, nullable: true, example: 'Meera Nair' }) name: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'HR Manager' }) designation: string | null;
  @ApiProperty({ type: String, nullable: true, example: '+971501234567' }) phone: string | null;
  @ApiProperty({ enum: REFERRAL_STATUSES }) status: string;
  @ApiProperty({ type: String, nullable: true, description: 'Why HR rejected it' }) note: string | null;
  @ApiProperty({ type: DocVerifiedResponse, nullable: true }) verified: DocVerifiedResponse | null;
}

export class DocDeclineResponse {
  @ApiProperty({ type: String, nullable: true, example: 'I have accepted another offer' }) reason: string | null;
  @ApiProperty() at: string;
}

export class DocWaiverResponse {
  @ApiProperty({ example: 'Internal move' }) reason: string;
  @ApiProperty({ type: PersonRefResponse }) by: PersonRefResponse;
  @ApiProperty() at: string;
}

export class DocRequestResponse {
  @ApiProperty() id: string;
  @ApiProperty({ enum: REQUEST_STATUSES, example: 'REQUESTED' }) status: string;
  @ApiProperty({ example: '2026-12-08', description: 'Shown to the candidate; nothing happens when it passes (Q24)' })
  dueDate: string;
  @ApiProperty() sentAt: string;
  @ApiProperty({ type: PersonRefResponse }) sentBy: PersonRefResponse;
  @ApiProperty({ type: DocWaiverResponse, nullable: true }) waived: DocWaiverResponse | null;
  @ApiProperty({
    description: 'The candidate has a working link (it is shown only when issued — see linkUrl); false once it expired',
  })
  linkActive: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'When the current link was issued' })
  linkIssuedAt: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '2026-12-24',
    description:
      'L1: the last day the current link works (location calendar): 14 days after it was issued, never before the ' +
      'send-by date. "Request again" issues a new link',
  })
  linkLastDay: string | null;
  @ApiProperty({ description: 'L1: the current link passed its last day (the candidate needs a new one)' })
  linkExpired: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'First time the candidate opened the link' })
  openedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) submittedAt: string | null;
  @ApiProperty({ description: 'The candidate confirmed they are willing to share the documents' }) willing: boolean;
  @ApiProperty({ type: DocDeclineResponse, nullable: true, description: 'BR-HIR-026: declined on the link' })
  declined: DocDeclineResponse | null;
  @ApiProperty({ type: DocReferralResponse, description: 'The background-verification referral' })
  referral: DocReferralResponse;
  @ApiProperty({
    type: DocVerifiedResponse,
    nullable: true,
    description: 'VERIFIED: who completed the review (D1) and when',
  })
  verified: DocVerifiedResponse | null;
  @ApiProperty({ type: String, nullable: true, description: 'Q20: files deleted 90 days after the application ended' })
  filesDeletedAt: string | null;
  @ApiProperty({ type: [DocItemResponse], description: 'The country’s checklist (BR-HIR-023)' })
  items: DocItemResponse[];
  @ApiProperty() createdAt: string;
  @ApiProperty() updatedAt: string;

  static from(this: void, r: DocRequestRecord, timezone: string): DocRequestResponse {
    const open = r.linkIssuedAt !== null && ['REQUESTED', 'OPENED', 'SUBMITTED', 'NEEDS_CHANGES'].includes(r.status);
    const expired = open && linkExpired(r.linkIssuedAt!, dayOf(r.dueDate), timezone);
    return {
      id: r.id,
      status: r.status,
      dueDate: dayOf(r.dueDate),
      sentAt: r.sentAt.toISOString(),
      sentBy: person(r.sentBy),
      waived:
        r.status === 'WAIVED' && r.waivedBy && r.waivedAt
          ? { reason: r.waivedReason ?? '', by: person(r.waivedBy), at: r.waivedAt.toISOString() }
          : null,
      linkActive: open && !expired,
      linkIssuedAt: r.linkIssuedAt?.toISOString() ?? null,
      linkLastDay: open ? linkLastDay(r.linkIssuedAt!, dayOf(r.dueDate), timezone) : null,
      linkExpired: expired,
      openedAt: r.openedAt?.toISOString() ?? null,
      submittedAt: r.submittedAt?.toISOString() ?? null,
      willing: r.willingAt !== null,
      declined:
        r.status === 'DECLINED' && r.declinedAt ? { reason: r.declineReason, at: r.declinedAt.toISOString() } : null,
      referral: {
        name: r.refName,
        designation: r.refDesignation,
        phone: r.refPhone,
        status: r.refStatus,
        note: r.refNote,
        verified: verifiedOf(r.refVerifiedBy, r.refVerifiedAt),
      },
      verified: r.status === 'VERIFIED' ? verifiedOf(r.verifiedBy, r.verifiedAt) : null,
      filesDeletedAt: r.filesPurgedAt?.toISOString() ?? null,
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
        verified: verifiedOf(i.verifiedBy, i.verifiedAt),
      })),
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }
}

export class DocumentsViewerResponse {
  @ApiProperty({ description: 'Ask (or ask again): Offers → Edit, HR interview or Offer stage, request still open' })
  canRequest: boolean;
  @ApiProperty({ description: 'Skip the check with a reason (BR-HIR-025)' }) canWaive: boolean;
  @ApiProperty({ description: 'Reopen a waived or declined request (BR-HIR-025)' }) canReopen: boolean;
  @ApiProperty({
    description: 'Verify / send back items and the referral and complete the review: Offers → Edit, request SUBMITTED',
  })
  canReview: boolean;
  @ApiProperty({ description: 'Download the candidate’s files (until they are deleted, Q20)' }) canDownload: boolean;
}

const verifiedOf = (by: Parameters<typeof person>[0] | null, at: Date | null): DocVerifiedResponse | null =>
  by && at ? { by: person(by), at: at.toISOString() } : null;

/** An application's pre-offer documents: the request (or null before HR asks) and whether an offer may be made. */
export class ApplicationDocumentsResponse {
  @ApiProperty() applicationId: string;
  @ApiProperty({ type: DocRequestResponse, nullable: true }) request: DocRequestResponse | null;
  @ApiProperty({ description: 'BR-HIR-011 gate: documents VERIFIED or the check WAIVED — the offer may be created' })
  cleared: boolean;
  @ApiProperty({ type: [DocChecklistItemResponse], description: 'What the candidate will be asked for (BR-HIR-023)' })
  checklist: DocChecklistItemResponse[];
  @ApiProperty({ type: DocumentsViewerResponse }) viewer: DocumentsViewerResponse;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'https://hrms.example.com/offer/documents/3q2-7wJ_uV0aY9Qb1x4kZcR8tLmN5pOe6sDf0gHiJkA',
    description:
      'The candidate’s private link — only in the response that issued it (request, request again, reopen, and a ' +
      'review completed with items sent back); null otherwise. Only its hash is kept; the earlier link stops ' +
      'working. The documents email carries it (see mail); with that email off, copy it into your own email.',
  })
  linkUrl: string | null;
  @ApiProperty({
    type: StageMailResponse,
    nullable: true,
    description:
      'The email this action made (Documents requested / sent back / verified): a DRAFT to send, edit or skip, or ' +
      'one already queued. null when that email is off, and on every other route.',
  })
  mail: StageMailResponse | null;

  static from(
    this: void,
    applicationId: string,
    request: DocRequestRecord | null,
    cleared: boolean,
    checklist: readonly DocSlot[],
    viewer: DocumentsViewerResponse,
    timezone: string,
    linkUrl: string | null = null,
  ): ApplicationDocumentsResponse {
    return {
      applicationId,
      request: request ? DocRequestResponse.from(request, timezone) : null,
      cleared,
      checklist: checklist.map((s) => ({ key: s.key, label: s.label, hint: s.hint, required: s.required })),
      viewer,
      linkUrl,
      mail: null,
    };
  }
}
