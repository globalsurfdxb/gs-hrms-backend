import { AppError } from '../../../shared/errors/app-error.js';
import { todayIn } from '../../../shared/time/calendar-day.js';
import type { FeedbackRequestStatus } from './candidate-feedback-request.js';

/* Candidate feedback results (Q28 B5, BR-HIR-063/066) — pure, no Nest, no Prisma. Unit-tested in
   candidate-feedback-results.spec.ts. The candidate's review of their interview, never the interviewer's scorecard
   (Q5). Results are anonymous: no names and never the remarks. Counts are per form version and choices are matched
   by id, never by text. Small numbers identify people, so a version's choice counts are shown only from
   RESULTS_MIN_ANSWERS answers. */

/** D3/D4: a version's counts are shown only from this many answers. */
export const RESULTS_MIN_ANSWERS = 3;

export interface ResultChoice {
  id: string;
  text: string;
}

export interface ResultQuestion {
  id: string;
  position: number;
  text: string;
  type: 'SINGLE_CHOICE' | 'MULTI_CHOICE';
  choices: ResultChoice[];
}

export interface ResultVersion {
  id: string;
  version: number;
  createdAt: Date;
  form: { id: string; name: string };
  questions: ResultQuestion[];
}

export interface ResultRequest {
  status: FeedbackRequestStatus;
  versionId: string;
  submittedAt: Date | null;
  interview: { round: string; startsAt: Date; timezone: string };
  job: { code: string; locationId: string };
  answers: { questionId: string; choiceId: string }[];
}

export interface ChoiceResult {
  id: string;
  text: string;
  /** Answers that picked it; null while the version has fewer than RESULTS_MIN_ANSWERS answers. */
  count: number | null;
}

export interface QuestionResult {
  id: string;
  position: number;
  text: string;
  type: 'SINGLE_CHOICE' | 'MULTI_CHOICE';
  /** Answers that answered this question (optional ones may be left out); null while hidden. */
  answered: number | null;
  choices: ChoiceResult[];
}

export interface VersionResult {
  form: { id: string; name: string };
  versionId: string;
  version: number;
  answered: number;
  /** False while fewer than RESULTS_MIN_ANSWERS answers: every count below is null. */
  shown: boolean;
  questions: QuestionResult[];
}

export interface FeedbackSummary {
  requests: number;
  open: number;
  answered: number;
  skipped: number;
  closed: number;
  /** BR-HIR-066: ANSWERED ÷ (requests − SKIPPED), a whole percent; null when nothing is left to answer. */
  responseRate: number | null;
  versions: VersionResult[];
}

/** BR-HIR-066: the response rate, as a whole percent. Skipped requests were never asked to the end. */
export function responseRate(requests: number, answered: number, skipped: number): number | null {
  const asked = requests - skipped;
  return asked > 0 ? Math.round((answered / asked) * 100) : null;
}

/** BR-HIR-066: a range runs forwards — 400 candidate_feedback.date_range otherwise. */
export function assertDateRange(from?: string, to?: string): void {
  if (from && to && from > to) {
    throw new AppError('candidate_feedback.date_range', 'The start date is after the end date', 400);
  }
}

/** BR-HIR-066: the interview date range, as days in the interview location's calendar (both ends included). */
export function inInterviewRange(startsAt: Date, timezone: string, from?: string, to?: string): boolean {
  const day = todayIn(timezone, startsAt);
  return (!from || day >= from) && (!to || day <= to);
}

/** BR-HIR-066: requests and response rate, then per form version (newest first) each question's choice counts —
    hidden below RESULTS_MIN_ANSWERS answers (BR-HIR-063). Only versions asked in the selection are listed. */
export function feedbackSummary(
  requests: readonly ResultRequest[],
  versions: readonly ResultVersion[],
): FeedbackSummary {
  const count = (s: FeedbackRequestStatus) => requests.filter((r) => r.status === s).length;
  const answered = count('ANSWERED');
  const skipped = count('SKIPPED');
  const asked = new Set(requests.map((r) => r.versionId));
  return {
    requests: requests.length,
    open: count('OPEN'),
    answered,
    skipped,
    closed: count('CLOSED'),
    responseRate: responseRate(requests.length, answered, skipped),
    versions: newestFirst(versions)
      .filter((v) => asked.has(v.id))
      .map((v) => versionResult(v, answeredOf(requests, v.id))),
  };
}

function versionResult(v: ResultVersion, answers: readonly ResultRequest[]): VersionResult {
  const shown = answers.length >= RESULTS_MIN_ANSWERS;
  const picks = new Map<string, number>();
  const answeredQ = new Map<string, number>();
  for (const r of answers) {
    const questions = new Set<string>();
    for (const a of r.answers) {
      picks.set(a.choiceId, (picks.get(a.choiceId) ?? 0) + 1);
      questions.add(a.questionId);
    }
    for (const q of questions) answeredQ.set(q, (answeredQ.get(q) ?? 0) + 1);
  }
  return {
    form: v.form,
    versionId: v.id,
    version: v.version,
    answered: answers.length,
    shown,
    questions: [...v.questions]
      .sort((a, b) => a.position - b.position)
      .map((q) => ({
        id: q.id,
        position: q.position,
        text: q.text,
        type: q.type,
        answered: shown ? (answeredQ.get(q.id) ?? 0) : null,
        choices: q.choices.map((c) => ({ id: c.id, text: c.text, count: shown ? (picks.get(c.id) ?? 0) : null })),
      })),
  };
}

const CSV_FIXED = ['Job', 'Location', 'Form', 'Version', 'Round', 'Interview date', 'Submitted'];

const ROUND_LABELS: Record<string, string> = {
  SCREENING_CALL: 'Screening call',
  TECHNICAL: 'Technical',
  HR: 'HR',
  FINAL: 'Final',
};

/** BR-HIR-066: the CSV — one row per answered request, anonymous (no name, never the remarks): job code, location,
    form, version, round, interview and submitted dates (location calendar), then one cell per question, "question:
    picks". Versions with fewer than RESULTS_MIN_ANSWERS answers in the selection are left out (BR-HIR-063). Rows by
    interview date. Cells go through csv.ts in the service. */
export function feedbackCsv(
  requests: readonly ResultRequest[],
  versions: readonly ResultVersion[],
): { header: string[]; rows: string[][] } {
  const byId = new Map(versions.map((v) => [v.id, v]));
  const rows: { at: number; cells: string[] }[] = [];
  let width = 1;
  for (const v of versions) {
    const answers = answeredOf(requests, v.id);
    if (answers.length < RESULTS_MIN_ANSWERS) continue;
    const questions = [...v.questions].sort((a, b) => a.position - b.position);
    width = Math.max(width, questions.length);
    for (const r of answers) {
      const tz = r.interview.timezone;
      const picked = new Set(r.answers.map((a) => a.choiceId));
      rows.push({
        at: r.interview.startsAt.getTime(),
        cells: [
          r.job.code,
          r.job.locationId,
          byId.get(v.id)!.form.name,
          String(v.version),
          ROUND_LABELS[r.interview.round] ?? r.interview.round,
          todayIn(tz, r.interview.startsAt),
          r.submittedAt ? todayIn(tz, r.submittedAt) : '',
          ...questions.map((q) => {
            const chosen = q.choices.filter((c) => picked.has(c.id)).map((c) => c.text);
            return `${q.text}: ${chosen.length ? chosen.join('; ') : '(no answer)'}`;
          }),
        ],
      });
    }
  }
  rows.sort((a, b) => a.at - b.at);
  const header = [...CSV_FIXED, ...Array.from({ length: width }, (_, i) => `Question ${i + 1}`)];
  return { header, rows: rows.map((r) => [...r.cells, ...Array<string>(header.length - r.cells.length).fill('')]) };
}

const answeredOf = (requests: readonly ResultRequest[], versionId: string) =>
  requests.filter((r) => r.versionId === versionId && r.status === 'ANSWERED');

const newestFirst = (versions: readonly ResultVersion[]) =>
  [...versions].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.version - a.version);
