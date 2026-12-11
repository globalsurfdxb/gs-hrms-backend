import { AppError, conflict } from '../../../shared/errors/app-error.js';
import { todayIn } from '../../../shared/time/calendar-day.js';
import { normaliseRounds, type FeedbackRound } from './candidate-feedback-form.js';
import { addDays } from './document.rules.js';

/* Pure rules for candidate feedback requests (Q28 B3, plan INTERVIEW_FEEDBACK_PLAN.md, BR-HIR-060…062) — no Nest, no
   Prisma. Unit-tested in candidate-feedback-request.spec.ts. This is the candidate's review of their interview, never
   the interviewer's scorecard of the candidate (Q5). */

export type FeedbackRequestStatus = 'OPEN' | 'ANSWERED' | 'SKIPPED' | 'CLOSED';
/** What HR see: an OPEN request past its link's last day shows as EXPIRED (computed, never stored). */
export type FeedbackRequestState = 'WAITING' | 'EXPIRED' | 'ANSWERED' | 'SKIPPED' | 'CLOSED';

/** BR-HIR-061: a link works for 14 days from the day it was issued (as the documents link, L1). */
export const FEEDBACK_LINK_VALID_DAYS = 14;
/** D6: HR may send a new link until 30 days after the interview. */
export const FEEDBACK_RESEND_DAYS = 30;
/** D6: the reminder goes 7 days after the link was issued. */
export const FEEDBACK_REMINDER_DAYS = 7;
export const REMARKS_MAX = 1000;

export interface FeedbackTrigger {
  /** The job's form, with its current version; null = the job asks for no feedback. */
  form: { currentVersionId: string | null } | null;
  rounds: readonly FeedbackRound[];
  round: FeedbackRound;
  candidateRemoved: boolean;
}

/** BR-HIR-060: the version to ask with when an interview is completed, or null when none is asked — the job has no
    form, the round is not ticked, or the candidate's data was removed. */
export function feedbackVersionFor(t: FeedbackTrigger): string | null {
  if (!t.form?.currentVersionId || t.candidateRemoved) return null;
  return normaliseRounds(t.rounds).includes(t.round) ? t.form.currentVersionId : null;
}

/** BR-HIR-061: the last day the link works, in the interview's calendar. */
export const feedbackLinkLastDay = (issuedAt: Date, timezone: string): string =>
  addDays(todayIn(timezone, issuedAt), FEEDBACK_LINK_VALID_DAYS);

export const feedbackLinkExpired = (issuedAt: Date, timezone: string, now: Date = new Date()): boolean =>
  todayIn(timezone, now) > feedbackLinkLastDay(issuedAt, timezone);

/** BR-HIR-061: the link works only while OPEN and not past its last day. Anything else is the same 404. */
export const feedbackLinkWorks = (
  r: { status: FeedbackRequestStatus; linkIssuedAt: Date },
  timezone: string,
  now: Date = new Date(),
): boolean => r.status === 'OPEN' && !feedbackLinkExpired(r.linkIssuedAt, timezone, now);

export function feedbackState(
  r: { status: FeedbackRequestStatus; linkIssuedAt: Date },
  timezone: string,
  now: Date = new Date(),
): FeedbackRequestState {
  if (r.status !== 'OPEN') return r.status;
  return feedbackLinkExpired(r.linkIssuedAt, timezone, now) ? 'EXPIRED' : 'WAITING';
}

/** D6: the last day HR may send a new link — 30 days after the interview's day. */
export const resendLastDay = (interviewStartsAt: Date, timezone: string): string =>
  addDays(todayIn(timezone, interviewStartsAt), FEEDBACK_RESEND_DAYS);

const notOpen = () =>
  conflict('candidate_feedback.not_open', 'This feedback request was already answered, skipped or closed');

/** BR-HIR-061 / D6: a new link only for an OPEN request, until 30 days after the interview. */
export function assertCanResend(
  r: { status: FeedbackRequestStatus },
  interview: { startsAt: Date; timezone: string },
  now: Date = new Date(),
): void {
  if (r.status !== 'OPEN') throw notOpen();
  if (todayIn(interview.timezone, now) > resendLastDay(interview.startsAt, interview.timezone)) {
    throw conflict(
      'candidate_feedback.resend_window',
      `A new link can be sent until ${FEEDBACK_RESEND_DAYS} days after the interview`,
    );
  }
}

export const canResend = (
  r: { status: FeedbackRequestStatus },
  interview: { startsAt: Date; timezone: string },
  now: Date = new Date(),
): boolean =>
  r.status === 'OPEN' && todayIn(interview.timezone, now) <= resendLastDay(interview.startsAt, interview.timezone);

/** HR may stop asking while the request is OPEN (expired too). */
export function assertCanSkip(r: { status: FeedbackRequestStatus }): void {
  if (r.status !== 'OPEN') throw notOpen();
}

/* ---------------------------------------------------------------- the candidate's answers (BR-HIR-062) */

export interface AskedQuestion {
  id: string;
  type: 'SINGLE_CHOICE' | 'MULTI_CHOICE';
  required: boolean;
  minPicks: number | null;
  maxPicks: number | null;
  choices: { id: string }[];
}

export interface GivenAnswer {
  questionId: string;
  choiceIds: string[];
}

export type AnswerProblem =
  'unknown_question' | 'answered_twice' | 'unknown_choice' | 'required' | 'one_choice' | 'too_few' | 'too_many';

/** BR-HIR-062: every required question answered; a single choice has exactly one pick; a multiple choice stays within
    its min / max (a minimum of one when answered at all); every choice belongs to its question in the asked version.
    Returns the picks to store, or throws 400 feedback_link.invalid_answers with `details.questions`. */
export function checkAnswers(
  questions: readonly AskedQuestion[],
  given: readonly GivenAnswer[],
): { questionId: string; choiceId: string }[] {
  const problems: { questionId: string; problem: AnswerProblem }[] = [];
  const byId = new Map(questions.map((q) => [q.id, q]));
  const picks = new Map<string, string[]>();
  for (const a of given) {
    const id = a.questionId.toLowerCase();
    if (!byId.has(id)) problems.push({ questionId: a.questionId, problem: 'unknown_question' });
    else if (picks.has(id)) problems.push({ questionId: id, problem: 'answered_twice' });
    else picks.set(id, [...new Set(a.choiceIds.map((c) => c.toLowerCase()))]);
  }
  const out: { questionId: string; choiceId: string }[] = [];
  for (const q of questions) {
    const chosen = picks.get(q.id) ?? [];
    const valid = new Set(q.choices.map((c) => c.id));
    const problem = ((): AnswerProblem | null => {
      if (chosen.some((c) => !valid.has(c))) return 'unknown_choice';
      if (chosen.length === 0) return q.required ? 'required' : null;
      if (q.type === 'SINGLE_CHOICE') return chosen.length === 1 ? null : 'one_choice';
      if (chosen.length < (q.minPicks ?? 1)) return 'too_few';
      if (chosen.length > (q.maxPicks ?? q.choices.length)) return 'too_many';
      return null;
    })();
    if (problem) problems.push({ questionId: q.id, problem });
    else for (const choiceId of chosen) out.push({ questionId: q.id, choiceId });
  }
  if (problems.length) {
    throw new AppError('feedback_link.invalid_answers', 'Some answers need another look', 400, {
      questions: problems,
    });
  }
  return out;
}

/** BR-HIR-062: remarks are plain text — line breaks kept (as \n), other control characters removed, trimmed, at most
    1,000 characters; empty = none. */
export function cleanRemarks(raw: string | null | undefined): string | null {
  const text = (raw ?? '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length > REMARKS_MAX) {
    throw new AppError('feedback_link.remarks_too_long', `Final remarks can be at most ${REMARKS_MAX} characters`);
  }
  return text || null;
}
