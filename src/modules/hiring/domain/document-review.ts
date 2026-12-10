import { AppError, conflict } from '../../../shared/errors/app-error.js';
import type { DocItemStatus } from './document-link.js';
import type { DocRequestStatus } from './document.rules.js';

/* Pure rules for HR's review of pre-offer documents (step 5a-ii PR 2, BR-HIR-024; decided D1, D3 2026-12-10) — no Nest,
   no Prisma. Unit-tested in document-review.spec.ts. HR decides each item that has files and the referral while the
   request is SUBMITTED, and may change a decision until the review is completed. Completing it gives one outcome:
   VERIFIED when everything decided is verified, else NEEDS_CHANGES (the candidate gets one list — D1). */

export type ReferralStatus = 'PENDING' | 'VERIFIED' | 'REJECTED';

export const REVIEW_NOTE_MAX = 500;

/** BR-HIR-024: HR reviews only what the candidate submitted (not drafts, not after the review). */
export function assertCanReview(status: DocRequestStatus): void {
  if (status !== 'SUBMITTED') {
    throw conflict(
      'documents.not_submitted',
      status === 'NEEDS_CHANGES'
        ? 'The candidate is fixing what was sent back; review it again once they resubmit'
        : 'Documents can be reviewed only after the candidate submits them',
    );
  }
}

/** BR-HIR-024: an item is verified only when files are attached (D3: an empty optional item is skipped). */
export function assertItemHasFiles(item: { label: string }, fileCount: number): void {
  if (fileCount === 0) throw conflict('documents.item_empty', `${item.label} has no files to review`);
}

/** BR-HIR-024: sending back needs a note (shown to the candidate). */
export function reviewNote(note: string): string {
  const text = note.trim();
  if (!text) throw new AppError('documents.note_required', 'Tell the candidate what to fix');
  return text;
}

export interface ReviewState {
  items: { label: string; status: DocItemStatus; fileCount: number }[];
  referral: ReferralStatus;
}

/** D1: the outcome of a completed review — 409 documents.review_incomplete (with `details.undecided`) while an item
    with files or the referral is not decided. */
export function reviewOutcome(s: ReviewState): 'VERIFIED' | 'NEEDS_CHANGES' {
  const undecided = s.items.filter((i) => i.fileCount > 0 && i.status !== 'VERIFIED' && i.status !== 'REJECTED');
  const labels = undecided.map((i) => i.label);
  if (s.referral === 'PENDING') labels.push('Referral');
  if (labels.length) {
    throw new AppError('documents.review_incomplete', `Verify or send back: ${labels.join(', ')}`, 409, {
      undecided: labels,
    });
  }
  const sentBack = s.items.some((i) => i.status === 'REJECTED') || s.referral === 'REJECTED';
  return sentBack ? 'NEEDS_CHANGES' : 'VERIFIED';
}
