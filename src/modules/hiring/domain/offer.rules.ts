import { AppError, conflict } from '../../../shared/errors/app-error.js';
import { isCalendarDay } from '../../../shared/time/calendar-day.js';
import { jobHistory } from './job.rules.js';
import { exitApplication, type Exit, type PipelineChange, type Stage } from './application.rules.js';
import { toMinor } from './requisition.rules.js';

/* Pure business rules for offers (BR-HIR-011…013, 027, 028) — no Nest, no Prisma. Unit-tested in offer.rules.spec.ts.
   Source of behaviour: gs-hrms lib/hiringStore.ts (createOffer, saveOfferLetter, sendOffer, revokeOfferLink,
   setOfferStatus, applyHire, withdrawAcceptedOffer) and components/hiring/HiringForms.tsx (OfferForm). The store does
   not guard status changes (setOfferStatus accepts any); the rules here follow what the screens offer. */

export const OFFER_STATUSES = ['DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'EXPIRED'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

/** BR-HIR-027: the offer life cycle (spec §4). */
export const OFFER_TRANSITIONS: Record<OfferStatus, readonly OfferStatus[]> = {
  /** Prepare the letter (stays DRAFT), send. */
  DRAFT: ['DRAFT', 'SENT'],
  /** Send again, withdraw the link, the candidate's answer; the system marks it EXPIRED (BR-HIR-050). */
  SENT: ['SENT', 'DRAFT', 'ACCEPTED', 'DECLINED', 'EXPIRED'],
  /** The candidate backed out before an employee exists. */
  ACCEPTED: ['DECLINED'],
  DECLINED: [],
  /** BR-HIR-050: HR withdraws the link or records a late answer (Q6); BR-HIR-052: the extension re-issues it (SENT
      with a new expiry date, letter and link). Send itself still refuses an EXPIRED offer (`assertCanSend`). */
  EXPIRED: ['DRAFT', 'ACCEPTED', 'DECLINED', 'SENT'],
};

const STATUS_WORD: Record<OfferStatus, string> = {
  DRAFT: 'a draft',
  SENT: 'out with the candidate',
  ACCEPTED: 'accepted',
  DECLINED: 'declined',
  EXPIRED: 'expired',
};

/** BR-HIR-027: refuse any change the life cycle does not allow (409 `offer.invalid_transition`). */
export function assertTransition(from: OfferStatus, to: OfferStatus): void {
  if (!OFFER_TRANSITIONS[from].includes(to)) {
    throw conflict('offer.invalid_transition', `This offer is ${STATUS_WORD[from]} and cannot be changed that way`);
  }
}

/** The probation periods the form offers, in months (also a DB check). */
export const PROBATION_MONTHS = [0, 1, 2, 3, 6] as const;
export const OFFER_LINES_MAX = 10;
export const LINE_LABEL_MAX = 60;
export const REASON_MAX = 500;

/** Default line labels per country (frontend UAE_OFFER_LINES / INDIA_OFFER_LINES). The first is Basic. */
export const DEFAULT_LINES = {
  UAE: ['Basic', 'Housing', 'Transport', 'Other allowances'],
  INDIA: ['Basic', 'House Rent Allowance', 'Special Allowance', 'Other Allowance'],
} as const;

type JobStatus = 'DRAFT' | 'OPEN' | 'ON_HOLD' | 'CLOSED' | 'FILLED';

export interface OfferApplicationState {
  stage: Stage;
  exit: Exit | null;
  jobStatus: JobStatus;
}

/** BR-HIR-011 / D7: an offer is made, sent or accepted only for a candidate at the Offer stage, still in the
    pipeline, on a job that is not closed or filled. */
export function assertOfferable(a: OfferApplicationState): void {
  if (a.exit || a.stage !== 'OFFER') {
    throw conflict('offer.wrong_stage', 'Move the candidate to the Offer stage first');
  }
  if (a.jobStatus === 'CLOSED' || a.jobStatus === 'FILLED') {
    throw conflict('offer.job_closed', 'This job is closed or filled; reopen it first');
  }
}

export interface OfferInput {
  lines: readonly { label: string; amount: string }[];
  joiningDate: string;
  expiryDate: string;
  probationMonths: number;
}

/** BR-HIR-011 input: lines with labels and amounts, Basic (the first) above zero, a positive total, joining and
    expiry not in the past in the location's timezone, expiry on or before joining. Returns the total in minor units. */
export function checkOfferInput(i: OfferInput, today: string): bigint {
  if (i.lines.length === 0) throw new AppError('offer.lines_required', 'Add the salary lines');
  if (i.lines.some((l) => !l.label.trim())) throw new AppError('offer.line_label_required', 'Name every salary line');
  const amounts = i.lines.map((l) => toMinor(l.amount));
  if (amounts[0] <= 0n) throw new AppError('offer.basic_required', 'Enter the Basic salary');
  const total = amounts.reduce((n, a) => n + a, 0n);
  if (total <= 0n) throw new AppError('offer.total_required', 'The package must be more than zero');
  if (!isCalendarDay(i.joiningDate)) throw new AppError('offer.invalid_date', 'The joining date is not a real date');
  if (!isCalendarDay(i.expiryDate)) throw new AppError('offer.invalid_date', 'The expiry date is not a real date');
  if (i.joiningDate < today) throw new AppError('offer.joining_in_past', 'The joining date is in the past');
  // An offer already past its expiry date could never be sent (BR-HIR-050).
  if (i.expiryDate < today) throw new AppError('offer.expiry_in_past', 'The expiry date is in the past');
  if (i.expiryDate > i.joiningDate) {
    throw new AppError('offer.expiry_after_joining', 'The offer must expire on or before the joining date');
  }
  return total;
}

/** Minor units back to a decimal string ("12500.00"). */
export const fromMinor = (n: bigint): string => `${n / 100n}.${(n % 100n).toString().padStart(2, '0')}`;

/** Q1 (decided 2026-12-03): above the requisition's maximum budget is a flag on the offer, not a refusal. */
export const isOverBudget = (totalMinor: bigint, budgetMax: string): boolean => totalMinor > toMinor(budgetMax);

/** BR-HIR-012: the letter can be prepared only while the offer is a draft (withdraw the link to change a sent one). */
export function assertCanPrepareLetter(status: OfferStatus): void {
  if (status !== 'DRAFT') {
    throw conflict(
      'offer.letter_locked',
      status === 'SENT' || status === 'EXPIRED'
        ? 'The letter is out with the candidate. Withdraw the link to change it.'
        : 'The letter cannot change once the candidate has answered',
    );
  }
}

/** Merge fields still in the letter, e.g. ["manager.name"]. */
export const missingFields = (html: string): string[] => [
  ...new Set([...html.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1])),
];

/** BR-HIR-012: send (or send again) only with a prepared letter that has no unfilled field. */
export function assertCanSend(status: OfferStatus, letterHtml: string | null): void {
  // BR-HIR-050/052: an expired offer goes out again only through the extension, with a new date.
  if (status === 'EXPIRED') {
    throw conflict('offer.expiry_passed', 'This offer has expired. Extend it to send it again with a new expiry date.');
  }
  assertTransition(status, 'SENT');
  if (!letterHtml) throw new AppError('offer.letter_required', 'Prepare the offer letter first');
  const missing = missingFields(letterHtml);
  if (missing.length) {
    throw new AppError('offer.letter_incomplete', 'The letter still has fields to fill', 400, {
      fields: missing,
    });
  }
}

/** BR-HIR-050: never send a link whose last day (YYYY-MM-DD) has already passed in the location — it would expire
    within the hour. An offer out with the candidate gets a new date through the extension (BR-HIR-052). */
export function assertExpiryAhead(expiryDay: string, today: string): void {
  if (expiryDay < today) {
    throw conflict(
      'offer.expiry_passed',
      'The offer’s expiry date has passed, so it cannot be sent. Extend it, or record the candidate’s answer.',
    );
  }
}

export interface ExtensionState {
  status: OfferStatus;
  expiryDay: string;
  joiningDay: string;
  letterEdited: boolean;
}

/** BR-HIR-052 (Q2 extension, decided 2026-12-07: re-issue): only an offer out with the candidate (SENT or EXPIRED)
    is extended, to a day that is today or later in the location, after the current expiry date and on or before the
    joining date. The letter is prepared again from the template (it prints the expiry date), so a letter HR edited by
    hand is overwritten only when HR said so (`replaceEditedLetter`, decided 2026-12-16): otherwise there would be no
    way to give the candidate more time, since nothing else changes the date. */
export function assertCanExtend(o: ExtensionState, newDay: string, today: string, replaceEditedLetter = false): void {
  if (!isOut(o.status)) {
    throw conflict('offer.not_sent', 'Only an offer that is out with the candidate can be extended');
  }
  if (o.letterEdited && !replaceEditedLetter) {
    throw conflict(
      'offer.letter_edited',
      'The letter was edited by hand. Extending prepares it again from the template and replaces those edits: confirm to go on.',
    );
  }
  if (!isCalendarDay(newDay)) throw new AppError('offer.invalid_date', 'The new expiry date is not a real date');
  if (newDay < today) throw new AppError('offer.expiry_in_past', 'The new expiry date is in the past');
  if (newDay <= o.expiryDay) {
    throw new AppError('offer.expiry_not_later', 'Choose a date after the current expiry date');
  }
  if (newDay > o.joiningDay) {
    throw new AppError('offer.expiry_after_joining', 'The offer must expire on or before the joining date');
  }
}

export type OfferDecision = 'ACCEPTED' | 'DECLINED';

/** BR-HIR-028: HR records the candidate's answer — only while the offer is out (SENT, or EXPIRED: allowed after
    expiry and without the letter being downloaded, Q6 decided 2026-12-03); the note is optional evidence. */
export function assertCanRecordResponse(status: OfferStatus, decision: OfferDecision): void {
  if (!isOut(status)) {
    throw conflict('offer.not_sent', 'Only an offer that is out with the candidate can be answered');
  }
  assertTransition(status, decision);
}

/** BR-HIR-013: withdrawing an acceptance needs a reason and no employee record yet. */
export function assertCanWithdrawAcceptance(status: OfferStatus, hasEmployee: boolean, reason: string): void {
  if (status !== 'ACCEPTED') {
    throw conflict('offer.not_accepted', 'Only an accepted offer can be withdrawn this way');
  }
  if (hasEmployee) {
    throw conflict('offer.employee_exists', 'An employee record exists for this hire. Close it from Offboarding.');
  }
  if (!reason.trim()) throw new AppError('offer.reason_required', 'Give the reason the candidate backed out');
}

/** BR-HIR-013: accepting makes the application HIRED (the only way there, BR-HIR-009). */
export function hireChange(a: { stage: Stage; exit: Exit | null }, offerCode: string): PipelineChange {
  return {
    stage: 'HIRED',
    exit: null,
    exitFrom: null,
    exitReason: null,
    exitNote: null,
    history: { from: a.exit ?? a.stage, to: 'HIRED', note: `Offer ${offerCode} accepted` },
  };
}

/** BR-HIR-013: declining takes the candidate out as WITHDRAWN "Offer declined". */
export function declineChange(a: { stage: Stage; exit: Exit | null; exitFrom: Stage | null }): PipelineChange {
  // The offer is being answered, so it no longer blocks the exit (BR-HIR-009).
  return exitApplication({ ...a, jobStatus: 'OPEN', offerSent: false }, 'WITHDRAWN', 'Offer declined', null);
}

/** BR-HIR-013: a withdrawn acceptance puts the application back at Offer, WITHDRAWN "Backed out after accepting". */
export function backedOutChange(reason: string, offerCode: string): PipelineChange {
  return {
    stage: 'OFFER',
    exit: 'WITHDRAWN',
    exitFrom: 'OFFER',
    exitReason: 'Backed out after accepting',
    exitNote: reason.trim(),
    history: { from: 'HIRED', to: 'WITHDRAWN', note: `Backed out after accepting ${offerCode}: ${reason.trim()}` },
  };
}

export interface JobFill {
  filled: number;
  positions: number;
  status: JobStatus;
}

/** BR-HIR-013: one more position filled; the job becomes FILLED when every position is (frontend applyHire). */
export function afterHire(j: JobFill): JobFill {
  const filled = j.filled + 1;
  const full = filled >= j.positions && (j.status === 'OPEN' || j.status === 'ON_HOLD');
  return { ...j, filled, status: full ? 'FILLED' : j.status };
}

/** BR-HIR-013: one position freed; a FILLED job opens again (frontend withdrawAcceptedOffer). */
export function afterBackOut(j: JobFill): JobFill {
  const filled = Math.max(0, j.filled - 1);
  return { ...j, filled, status: j.status === 'FILLED' && filled < j.positions ? 'OPEN' : j.status };
}

/** BR-HIR-013: the job's History lines for a hire or a back-out (frontend applyHire / withdrawAcceptedOffer). The
    status line is written by the system. */
export function fillHistory(
  kind: 'hired' | 'backedOut',
  candidateName: string,
  offerCode: string,
  before: JobFill,
  after: JobFill,
): { byActor: string; bySystem: string | null } {
  const what = kind === 'hired' ? 'accepted' : 'backed out after accepting';
  return {
    byActor: `${candidateName} ${what} ${offerCode}: ${after.filled} of ${after.positions} positions filled`,
    bySystem: before.status !== after.status ? jobHistory.status(before.status, after.status) : null,
  };
}

/** Out with the candidate: SENT, or EXPIRED and not yet withdrawn or answered. Blocks exits like SENT (BR-HIR-009). */
export const isOut = (status: OfferStatus): boolean => status === 'SENT' || status === 'EXPIRED';

/** BR-HIR-050 (Q2, 2026-12-07): a SENT offer expires once its expiry date (YYYY-MM-DD, the last day to answer) is
    before today in the location's timezone. */
export const offerExpired = (o: { status: OfferStatus; expiryDay: string }, today: string): boolean =>
  o.status === 'SENT' && o.expiryDay < today;
