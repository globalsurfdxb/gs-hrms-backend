import { AppError, conflict } from '../../../shared/errors/app-error.js';
import { todayIn } from '../../../shared/time/calendar-day.js';
import { addDays, type DocApplicationState, type DocRequestStatus } from './document.rules.js';

/* Pure rules for the candidate's documents link (step 5a-ii, BR-HIR-023, 024, 026; plan PREOFFER_DOCS_PLAN.md) — no
   Nest, no Prisma. Unit-tested in document-link.spec.ts. Source of behaviour: gs-hrms app/offer/documents/[token]/
   page.tsx, with the gaps the plan lists closed (one phone rule, length limits, guarded transitions). */

export type DocItemStatus = 'PENDING' | 'RECEIVED' | 'VERIFIED' | 'REJECTED';

/** D2: several files per item (e.g. three payslips), up to five. Ten MB each (core/files). */
export const MAX_FILES_PER_ITEM = 5;
/** Q18: PDF, PNG and JPG only — no Word files on the candidate's link. */
export const PREOFFER_FILE_TYPES = ['.pdf', '.png', '.jpg', '.jpeg'] as const;
export const REFERRAL_TEXT_MAX = 120;
/** The phone as typed, before spaces and dashes are removed. */
export const REFERRAL_PHONE_INPUT_MAX = 25;
export const DECLINE_REASON_MAX = 500;

/** While the candidate is being asked; a SUBMITTED request is shown read-only while HR reviews it. */
const LINK_STATUSES: readonly DocRequestStatus[] = ['REQUESTED', 'OPENED', 'SUBMITTED', 'NEEDS_CHANGES'];
/** Where the candidate may change answers and files. */
const EDITABLE: readonly DocRequestStatus[] = ['REQUESTED', 'OPENED', 'NEEDS_CHANGES'];

/** The link works only while the candidate is being asked, still in the pipeline and before any offer. Anything else
    is the same "not a valid link" (no disclosure of why). */
export function linkOpen(status: DocRequestStatus, app: DocApplicationState): boolean {
  return LINK_STATUSES.includes(status) && !app.exit && app.stage !== 'HIRED' && !app.hasOffer;
}

export const candidateCanEdit = (status: DocRequestStatus): boolean => EDITABLE.includes(status);

/** L1 (decided 2026-12-11): a link works for 14 days from the day it was issued. Every new link (request, request
    again, send back, reopen) starts a fresh 14 days. */
export const LINK_VALID_DAYS = 14;

/** L1: the last day the link works, in the location's calendar — 14 days after the day it was issued, and never before
    the "send by" day HR chose. */
export function linkLastDay(issuedAt: Date, dueDate: string, timezone: string): string {
  const fixed = addDays(todayIn(timezone, issuedAt), LINK_VALID_DAYS);
  return fixed > dueDate ? fixed : dueDate;
}

/** L1: the link stopped working (the day after its last day began in the location). */
export const linkExpired = (issuedAt: Date, dueDate: string, timezone: string, now: Date = new Date()): boolean =>
  todayIn(timezone, now) > linkLastDay(issuedAt, dueDate, timezone);

/** BR-HIR-024: answers and files change only before submitting, or after HR sent something back. */
export function assertCandidateCanEdit(status: DocRequestStatus): void {
  if (!candidateCanEdit(status)) {
    throw conflict(
      'docs_link.submitted',
      'You have already submitted your documents. The HR team is reviewing them and will contact you if anything is needed.',
    );
  }
}

/** BR-HIR-024: verified items are never changed by the candidate; at most MAX_FILES_PER_ITEM files per item. */
export function assertItemChangeable(item: { label: string; status: DocItemStatus }): void {
  if (item.status === 'VERIFIED') {
    throw conflict('docs_link.item_verified', `${item.label} has already been verified and cannot be changed`);
  }
}

export function assertRoomForFile(item: { label: string }, fileCount: number): void {
  if (fileCount >= MAX_FILES_PER_ITEM) {
    throw conflict(
      'docs_link.too_many_files',
      `${item.label} already has ${MAX_FILES_PER_ITEM} files. Remove one to add another.`,
    );
  }
}

/** After the candidate adds or removes a file: RECEIVED with files, PENDING without. A sent-back item becomes
    RECEIVED again once changed, so the note stays visible until HR reviews it again. */
export const itemStatusAfterChange = (fileCount: number): 'PENDING' | 'RECEIVED' =>
  fileCount > 0 ? 'RECEIVED' : 'PENDING';

/** One phone rule for the referral: spaces, dashes, dots and brackets removed; an optional leading +. */
export const normalisePhone = (raw: string): string => raw.replace(/[\s\-.()]/g, '');

const PHONE = /^\+?\d{7,15}$/;

export interface ReferralInput {
  name: string | null;
  designation: string | null;
  phone: string | null;
}

/** BR-HIR-023: the referral needs a name, a designation and a phone of 7–15 digits. */
export function referralProblems(r: ReferralInput): string[] {
  const problems: string[] = [];
  if (!r.name?.trim()) problems.push('Referral: give the name');
  if (!r.designation?.trim()) problems.push('Referral: give the designation');
  if (!r.phone || !PHONE.test(r.phone)) problems.push('Referral: give a phone number of 7 to 15 digits');
  return problems;
}

/** A referral phone as saved in a draft: empty clears it; otherwise it must already be valid (400), so what is stored
    is always a phone (frontend: save the phone on blur, not on every key). */
export function phoneForDraft(raw: string | null): string | null {
  const phone = normalisePhone(raw ?? '');
  if (!phone) return null;
  if (!PHONE.test(phone)) {
    throw new AppError('docs_link.phone_invalid', 'Give a phone number of 7 to 15 digits (a leading + is allowed)');
  }
  return phone;
}

/** BR-HIR-026: the candidate may decline while being asked — also after submitting, never once verified. Other
    statuses never reach here (the link is dead). */
export function assertCanDecline(status: DocRequestStatus): void {
  if (!LINK_STATUSES.includes(status)) {
    throw conflict('docs_link.closed', 'This request is closed. Please contact the HR team.');
  }
}

/** BR-HIR-024: a verified referral is never changed by the candidate (like a verified item). */
export function assertReferralChangeable(status: 'PENDING' | 'VERIFIED' | 'REJECTED'): void {
  if (status === 'VERIFIED') {
    throw conflict('docs_link.referral_verified', 'Your referral has already been verified and cannot be changed');
  }
}

export interface SubmitState {
  willing: boolean;
  items: { label: string; required: boolean; status: DocItemStatus; fileCount: number }[];
  referral: ReferralInput & { status: 'PENDING' | 'VERIFIED' | 'REJECTED' };
}

/** BR-HIR-024: to submit — willing, every required item attached, every sent-back item and a sent-back referral
    changed, a valid referral. Returns what is missing, in words (empty = may submit). */
export function submitProblems(s: SubmitState): string[] {
  const problems: string[] = [];
  if (!s.willing) problems.push('Confirm that you are willing to share your documents');
  for (const item of s.items) {
    if (item.status === 'REJECTED') problems.push(`${item.label}: replace the file the HR team sent back`);
    else if (item.required && item.fileCount === 0) problems.push(`${item.label}: attach at least one file`);
  }
  if (s.referral.status === 'REJECTED') problems.push('Referral: update the referral the HR team sent back');
  return [...problems, ...referralProblems(s.referral)];
}
