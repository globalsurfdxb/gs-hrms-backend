import { AppError, conflict } from '../../../shared/errors/app-error.js';

/* Where a job is posted on the job boards (job distribution B3, BR-HIR-070; JOB_DISTRIBUTION_PLAN.md D10, D11, decided
   2026-12-14). Pure — no Nest, no Prisma. Unit-tested in job-posting.spec.ts.

   - A record only: HR posts on the board by hand and notes it here; the HRMS sends nothing to a board.
   - Recorded on an OPEN job only, posted today or earlier (the job location's calendar).
   - While the job is not OPEN (on hold, filled, closed — by hand or by its closing date), a LIVE posting is a take-down
     reminder, on the job and the hiring dashboard, until it is marked removed.
   - Corrected while LIVE (board name, link, date); never deleted. A mistake is marked removed as MISTAKE. A removed
     posting is final — when the job opens again, a posting taken down is offered for reposting (a new record). */

export const POSTING_BOARDS = ['LINKEDIN', 'NAUKRI', 'BAYT', 'INDEED', 'OTHER'] as const;
export type PostingBoard = (typeof POSTING_BOARDS)[number];
export const POSTING_REMOVALS = ['TAKEN_DOWN', 'MISTAKE'] as const;
export type PostingRemoval = (typeof POSTING_REMOVALS)[number];

export const BOARD_LABEL: Record<Exclude<PostingBoard, 'OTHER'>, string> = {
  LINKEDIN: 'LinkedIn',
  NAUKRI: 'Naukri',
  BAYT: 'Bayt',
  INDEED: 'Indeed',
};

/** "Naukri", or the board name HR typed for OTHER. */
export const boardLabel = (board: string, boardName: string): string =>
  board === 'OTHER' ? boardName : (BOARD_LABEL[board as keyof typeof BOARD_LABEL] ?? board);

export interface PostingDraft {
  board: PostingBoard;
  boardName: string;
  url: string;
  postedOn: string;
}

/** BR-HIR-070: a new posting. 409 job_posting.job_not_open; 400 job_posting.board_name, job_posting.posted_in_future.
    Returns the draft with the board name trimmed (empty unless OTHER). */
export function checkNewPosting(d: PostingDraft, jobStatus: string, today: string): PostingDraft {
  if (jobStatus !== 'OPEN') {
    throw conflict('job_posting.job_not_open', 'Postings are recorded on open jobs only');
  }
  return checkPostingFields(d, today);
}

/** The fields, on create and on a correction. */
export function checkPostingFields(d: PostingDraft, today: string): PostingDraft {
  const boardName = d.board === 'OTHER' ? d.boardName.trim() : '';
  if (d.board === 'OTHER' && (boardName.length < 2 || boardName.length > 60)) {
    throw new AppError('job_posting.board_name', 'Type the name of the board (2 to 60 characters)');
  }
  if (d.postedOn > today) {
    throw new AppError('job_posting.posted_in_future', 'The posting date cannot be in the future');
  }
  return { ...d, boardName, url: d.url.trim() };
}

/** 409 job_posting.removed: a removed posting is final. */
export function assertLive(p: { status: string }): void {
  if (p.status !== 'LIVE') throw conflict('job_posting.removed', 'This posting was already marked removed');
}

/** BR-HIR-070: marking removed — on or after the day it was posted, not in the future. 400 job_posting.removed_on. */
export function checkRemoval(removedOn: string, postedOn: string, today: string): void {
  if (removedOn > today)
    throw new AppError('job_posting.removed_on', 'The day it was taken down cannot be in the future');
  if (removedOn < postedOn) {
    throw new AppError('job_posting.removed_on', 'The day it was taken down cannot be before the day it was posted');
  }
}

/** D11: a LIVE posting on a job that is not OPEN must be taken down from the board. */
export const needsTakeDown = (p: { status: string }, jobStatus: string): boolean =>
  p.status === 'LIVE' && jobStatus !== 'OPEN';

/** D11: the job is OPEN again and this posting was taken down, with nothing live on that board now — offer to repost. */
export function offerRepost(
  p: { status: string; removedReason: string | null; board: string; boardName: string },
  jobStatus: string,
  all: readonly { status: string; board: string; boardName: string }[],
): boolean {
  if (jobStatus !== 'OPEN' || p.status !== 'REMOVED' || p.removedReason !== 'TAKEN_DOWN') return false;
  const key = boardLabel(p.board, p.boardName).toLowerCase();
  return !all.some((o) => o.status === 'LIVE' && boardLabel(o.board, o.boardName).toLowerCase() === key);
}

/** The job's History tab. */
export const postingHistory = {
  recorded: (label: string) => `Posted on ${label}`,
  corrected: (label: string, fields: string[]) => `${label} posting corrected: ${fields.join(', ')}`,
  removed: (label: string, reason: PostingRemoval) =>
    reason === 'MISTAKE' ? `${label} posting removed (recorded by mistake)` : `${label} posting taken down`,
};
