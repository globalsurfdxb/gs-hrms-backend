import { AppError, conflict } from '../../../shared/errors/app-error.js';
import type { Exit, Stage } from './application.rules.js';

/* Pure business rules for pre-offer documents (BR-HIR-023…025) — no Nest, no Prisma. Unit-tested in
   document.rules.spec.ts. Source of behaviour: gs-hrms lib/hiringDocs.ts (slotsFor, requestDocs, waiveDocs, reopenDocs,
   docsCleared) and app/hiring/candidates/[id]/page.tsx (where the panel shows). Step 5a-i builds the request record,
   its checklist and HR's waive / reopen; files, the candidate's page, verify / send back and the referral are 5a-ii. */

export type DocRequestStatus =
  'REQUESTED' | 'OPENED' | 'SUBMITTED' | 'NEEDS_CHANGES' | 'VERIFIED' | 'DECLINED' | 'WAIVED';

export type CountryTemplate = 'UAE' | 'INDIA';

export interface DocSlot {
  key: string;
  label: string;
  hint: string;
  required: boolean;
}

/** BR-HIR-023: the fixed checklist per country (frontend INDIA_SLOTS / UAE_SLOTS, in their order). */
export const DOC_CHECKLIST: Record<CountryTemplate, readonly DocSlot[]> = {
  UAE: [
    { key: 'passport', label: 'Passport copy', hint: 'The photo page and the last page', required: true },
    {
      key: 'education',
      label: 'Education certificates',
      hint: 'Highest qualification; attested if you have it',
      required: true,
    },
    { key: 'experience', label: 'Experience letters', hint: 'From your previous employers', required: true },
    { key: 'payslips', label: 'Last 3 months’ payslips', hint: 'From your existing company', required: true },
    { key: 'visa', label: 'Residence visa / Emirates ID', hint: 'If you already have them', required: false },
    { key: 'resignation', label: 'Resignation email / acceptance', hint: 'If available', required: false },
  ],
  INDIA: [
    { key: 'education', label: 'Education certificates', hint: '10th & 12th grade, bachelor’s degree', required: true },
    { key: 'aadhaar', label: 'Aadhaar card', hint: 'Both sides', required: true },
    { key: 'pan', label: 'PAN card', hint: 'A clear copy', required: true },
    { key: 'experience', label: 'Experience letters', hint: 'From your previous employers', required: true },
    { key: 'payslips', label: 'Last 3 months’ payslips', hint: 'From your existing company', required: true },
    { key: 'resignation', label: 'Resignation email / acceptance', hint: 'If available', required: false },
  ],
};

/** Default "send by" date: five days from today (frontend DocsPanel). */
export const DEFAULT_DUE_DAYS = 5;
export const WAIVE_REASON_MAX = 500;

/** Where documents may be asked for: an application still in the pipeline at the HR interview or Offer stage. */
const REQUEST_STAGES: readonly Stage[] = ['HR_INTERVIEW', 'OFFER'];

/** Statuses in which the candidate is still being asked (request again keeps the same link and answers). */
const OPEN_STATUSES: readonly DocRequestStatus[] = ['REQUESTED', 'OPENED', 'SUBMITTED', 'NEEDS_CHANGES'];

export interface DocApplicationState {
  stage: Stage;
  exit: Exit | null;
  /** An offer already exists for the application. */
  hasOffer: boolean;
}

/** BR-HIR-024: ask, ask again or waive only for an active candidate at HR interview or Offer, before any offer. */
export function assertCanCollect(a: DocApplicationState): void {
  if (a.exit || a.stage === 'HIRED') {
    throw conflict('documents.application_inactive', 'This candidate is no longer in the pipeline');
  }
  if (!REQUEST_STAGES.includes(a.stage)) {
    throw conflict('documents.wrong_stage', 'Documents are collected at the HR interview or Offer stage');
  }
  if (a.hasOffer) throw conflict('documents.offer_exists', 'An offer has already been created for this candidate');
}

/** BR-HIR-024: asking again reuses the request; only while the candidate is still being asked. */
export function assertCanRequestAgain(status: DocRequestStatus): void {
  if (!OPEN_STATUSES.includes(status)) {
    throw conflict(
      'documents.not_open',
      status === 'VERIFIED'
        ? 'The documents are already verified'
        : 'The request is closed; reopen it to collect the documents again',
    );
  }
}

/** The due date: today or later in the location's timezone. */
export function checkDueDate(dueDate: string, today: string): void {
  if (dueDate < today) throw new AppError('documents.due_in_past', 'The "send by" date is in the past');
}

/** BR-HIR-025: waive with a reason; not once verified, waived or declined (reopen first). */
export function checkWaive(status: DocRequestStatus | null, reason: string): void {
  if (!reason.trim()) throw new AppError('documents.reason_required', 'Give a reason for skipping the document check');
  if (status === 'VERIFIED') throw conflict('documents.not_open', 'The documents are already verified');
  if (status === 'WAIVED') throw conflict('documents.not_open', 'The document check is already waived');
  if (status === 'DECLINED') {
    throw conflict('documents.not_open', 'The candidate declined; reopen the request first');
  }
}

/** BR-HIR-025: a WAIVED or DECLINED request goes back to REQUESTED — but not after an offer exists, which relied on
    the check being cleared. */
export function checkReopen(status: DocRequestStatus, a: DocApplicationState): void {
  if (status !== 'WAIVED' && status !== 'DECLINED') {
    throw conflict('documents.not_reopenable', 'Only a waived or declined request can be reopened');
  }
  if (a.exit || a.stage === 'HIRED') {
    throw conflict('documents.application_inactive', 'This candidate is no longer in the pipeline');
  }
  if (a.hasOffer) throw conflict('documents.offer_exists', 'An offer has already been created for this candidate');
}

/** BR-HIR-011: the documents gate before an offer — verified, or the check waived. */
export const docsCleared = (status: DocRequestStatus | null): boolean => status === 'VERIFIED' || status === 'WAIVED';

/** Adds whole days to a "YYYY-MM-DD" day. */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
