import { ApiProperty } from '@nestjs/swagger';
import { dayOf } from '../../../../shared/time/calendar-day.js';
import type { DocSlot } from '../../domain/document.rules.js';
import type { DocRequestRecord } from '../../infrastructure/documents.repository.js';
import { PersonRefResponse, person } from './common.response.js';

/* Explicit response shapes for pre-offer documents (step 5a-i). Enums are returned as stored (UPPER_SNAKE). */

const REQUEST_STATUSES = ['REQUESTED', 'OPENED', 'SUBMITTED', 'NEEDS_CHANGES', 'VERIFIED', 'DECLINED', 'WAIVED'];
const ITEM_STATUSES = ['PENDING', 'RECEIVED', 'VERIFIED', 'REJECTED'];

export class DocChecklistItemResponse {
  @ApiProperty({ example: 'passport' }) key: string;
  @ApiProperty({ example: 'Passport copy' }) label: string;
  @ApiProperty({ example: 'The photo page and the last page' }) hint: string;
  @ApiProperty({ example: true }) required: boolean;
}

export class DocItemResponse extends DocChecklistItemResponse {
  @ApiProperty({ enum: ITEM_STATUSES, example: 'PENDING' }) status: string;
  @ApiProperty({ type: String, nullable: true, description: 'Why HR sent it back (step 5a-ii)' }) note: string | null;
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
  @ApiProperty({ type: [DocItemResponse], description: 'The country’s checklist (BR-HIR-023)' })
  items: DocItemResponse[];
  @ApiProperty() createdAt: string;
  @ApiProperty() updatedAt: string;

  static from(this: void, r: DocRequestRecord): DocRequestResponse {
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
      items: r.items.map((i) => ({
        key: i.key,
        label: i.label,
        hint: i.hint,
        required: i.required,
        status: i.status,
        note: i.note,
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
}

/** An application's pre-offer documents: the request (or null before HR asks) and whether an offer may be made. */
export class ApplicationDocumentsResponse {
  @ApiProperty() applicationId: string;
  @ApiProperty({ type: DocRequestResponse, nullable: true }) request: DocRequestResponse | null;
  @ApiProperty({ description: 'BR-HIR-011 gate: documents VERIFIED or the check WAIVED — the offer may be created' })
  cleared: boolean;
  @ApiProperty({ type: [DocChecklistItemResponse], description: 'What the candidate will be asked for (BR-HIR-023)' })
  checklist: DocChecklistItemResponse[];
  @ApiProperty({ type: DocumentsViewerResponse }) viewer: DocumentsViewerResponse;

  static from(
    this: void,
    applicationId: string,
    request: DocRequestRecord | null,
    cleared: boolean,
    checklist: readonly DocSlot[],
    viewer: DocumentsViewerResponse,
  ): ApplicationDocumentsResponse {
    return {
      applicationId,
      request: request ? DocRequestResponse.from(request) : null,
      cleared,
      checklist: checklist.map((s) => ({ key: s.key, label: s.label, hint: s.hint, required: s.required })),
      viewer,
    };
  }
}
