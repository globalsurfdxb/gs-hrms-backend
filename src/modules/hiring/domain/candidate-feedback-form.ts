import { AppError, conflict } from '../../../shared/errors/app-error.js';

/* Candidate feedback forms (decided 2026-12-11, INTERVIEW_FEEDBACK_PLAN.md D2, D9, D12; BR-HIR-057/058). The
   candidate's review of their interview experience — not the interviewer's scorecard of the candidate (spec Q5). Pure:
   no Nest, no Prisma. Unit-tested in candidate-feedback-form.spec.ts. There is no frontend prototype: the backend spec
   comes first. */

export const QUESTION_TYPES = ['SINGLE_CHOICE', 'MULTI_CHOICE'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** D12: the limits of a form. */
export const FORM_LIMITS = {
  nameMin: 3,
  nameMax: 80,
  questionsMin: 1,
  questionsMax: 15,
  questionMin: 3,
  questionMax: 200,
  choicesMin: 2,
  choicesMax: 10,
  choiceMax: 100,
  remarksLabelMin: 3,
  remarksLabelMax: 100,
  /** The candidate's final remarks (BR-HIR-062, built in B3). */
  remarksMax: 1000,
} as const;

export const DEFAULT_REMARKS_LABEL = 'Final remarks';

export interface QuestionInput {
  text: string;
  type: QuestionType;
  required: boolean;
  minPicks?: number | null;
  maxPicks?: number | null;
  choices: string[];
}

export interface FormInput {
  name: string;
  remarksLabel: string;
  questions: QuestionInput[];
}

export interface CheckedQuestion {
  text: string;
  type: QuestionType;
  required: boolean;
  minPicks: number | null;
  maxPicks: number | null;
  choices: string[];
}

export interface CheckedForm {
  name: string;
  remarksLabel: string;
  questions: CheckedQuestion[];
}

/** Plain text on one line: line breaks and tabs become spaces, runs of spaces one, control characters go. */
export const oneLine = (s: string): string =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const invalid = (message: string, path: string) =>
  new AppError('candidate_feedback_form.invalid', message, 400, { path });

/** BR-HIR-057: a form's shape — the counts and lengths (also in the DTO), plus what a DTO cannot see: distinct
    choices, picks only on multiple choice, 1 ≤ min ≤ max ≤ the number of choices. Returns the text cleaned. */
export function checkForm(input: FormInput): CheckedForm {
  const L = FORM_LIMITS;
  const name = oneLine(input.name);
  if (name.length < L.nameMin || name.length > L.nameMax) {
    throw invalid(`The name needs ${L.nameMin}–${L.nameMax} characters`, 'name');
  }
  const remarksLabel = oneLine(input.remarksLabel);
  if (remarksLabel.length < L.remarksLabelMin || remarksLabel.length > L.remarksLabelMax) {
    throw invalid(`The final remarks label needs ${L.remarksLabelMin}–${L.remarksLabelMax} characters`, 'remarksLabel');
  }
  if (input.questions.length < L.questionsMin || input.questions.length > L.questionsMax) {
    throw invalid(`A form has ${L.questionsMin}–${L.questionsMax} questions`, 'questions');
  }
  const seenQuestions = new Set<string>();
  const questions = input.questions.map((q, i): CheckedQuestion => {
    const at = `questions.${i}`;
    const text = oneLine(q.text);
    if (text.length < L.questionMin || text.length > L.questionMax) {
      throw invalid(`Question ${i + 1} needs ${L.questionMin}–${L.questionMax} characters`, `${at}.text`);
    }
    if (seenQuestions.has(text.toLowerCase())) throw invalid(`Question ${i + 1} is asked twice`, `${at}.text`);
    seenQuestions.add(text.toLowerCase());
    if (!QUESTION_TYPES.includes(q.type)) throw invalid(`Question ${i + 1} has no valid type`, `${at}.type`);

    if (q.choices.length < L.choicesMin || q.choices.length > L.choicesMax) {
      throw invalid(`Question ${i + 1} needs ${L.choicesMin}–${L.choicesMax} choices`, `${at}.choices`);
    }
    const seen = new Set<string>();
    const choices = q.choices.map((c, j) => {
      const t = oneLine(c);
      if (t.length < 1 || t.length > L.choiceMax) {
        throw invalid(`Choice ${j + 1} of question ${i + 1} needs 1–${L.choiceMax} characters`, `${at}.choices.${j}`);
      }
      if (seen.has(t.toLowerCase())) {
        throw invalid(`Question ${i + 1} has the choice “${t}” twice`, `${at}.choices.${j}`);
      }
      seen.add(t.toLowerCase());
      return t;
    });

    const minPicks = q.minPicks ?? null;
    const maxPicks = q.maxPicks ?? null;
    if (q.type === 'SINGLE_CHOICE') {
      if (minPicks !== null || maxPicks !== null) {
        throw invalid(`Question ${i + 1} is single choice: it has no minimum or maximum picks`, `${at}.minPicks`);
      }
    } else {
      for (const [v, key] of [
        [minPicks, 'minPicks'],
        [maxPicks, 'maxPicks'],
      ] as const) {
        if (v !== null && (!Number.isInteger(v) || v < 1 || v > choices.length)) {
          throw invalid(`Question ${i + 1}: picks must be between 1 and ${choices.length}`, `${at}.${key}`);
        }
      }
      if (minPicks !== null && maxPicks !== null && minPicks > maxPicks) {
        throw invalid(`Question ${i + 1}: the minimum picks are more than the maximum`, `${at}.minPicks`);
      }
    }
    return { text, type: q.type, required: q.required, minPicks, maxPicks, choices };
  });
  return { name, remarksLabel, questions };
}

/** BR-HIR-058: an archived form is not changed or made the default — restore it first. */
export function assertNotArchived(form: { archivedAt: Date | null }): void {
  if (form.archivedAt) {
    throw conflict('candidate_feedback_form.archived', 'This form is archived. Restore it first.');
  }
}

/** BR-HIR-058: the default form is never archived — make another form the default first. */
export function assertCanArchive(form: { isDefault: boolean; archivedAt: Date | null }): void {
  if (form.archivedAt) throw conflict('candidate_feedback_form.archived', 'This form is already archived');
  if (form.isDefault) {
    throw conflict('candidate_feedback_form.default', 'This is the default form. Make another form the default first.');
  }
}

export function assertCanRestore(form: { archivedAt: Date | null }): void {
  if (!form.archivedAt) throw conflict('candidate_feedback_form.not_archived', 'This form is not archived');
}

/** What uses a form: jobs that ask with it (B2) and feedback requests made from any of its versions (B3). */
export interface FormUsage {
  jobs: number;
  requests: number;
}

export const formInUse = (u: FormUsage): boolean => u.jobs > 0 || u.requests > 0;

/** D9: only a form nothing ever used is deleted; any other is archived, so its versions and answers stay. The default
    is never deleted either. */
export function assertCanDelete(form: { isDefault: boolean }, usage: FormUsage): void {
  if (form.isDefault) {
    throw conflict('candidate_feedback_form.default', 'This is the default form. Make another form the default first.');
  }
  if (formInUse(usage)) {
    throw new AppError(
      'candidate_feedback_form.in_use',
      'This form has been used on a job or sent to candidates. Archive it instead.',
      409,
      { ...usage },
    );
  }
}

/* ------------------------------------------------------------------------------------------------ on a job (B2) */

/** D1: the rounds a job can ask after, in the interview form's order. */
const ROUND_ORDER = ['SCREENING_CALL', 'TECHNICAL', 'HR', 'FINAL'] as const;
export type FeedbackRound = (typeof ROUND_ORDER)[number];
export const ALL_FEEDBACK_ROUNDS: readonly FeedbackRound[] = ROUND_ORDER;

/** The rounds de-duplicated, in the interview form's order (so the same rounds in another order are no change). */
export const normaliseRounds = (rounds: readonly FeedbackRound[]): FeedbackRound[] =>
  ROUND_ORDER.filter((r) => rounds.includes(r));

/** BR-HIR-059: a job asks with a form that exists and — when it is newly chosen — is not archived (a job may keep an
    archived form it already had until someone changes it, D9). While a form is set at least one round asks. */
export function checkJobFeedback(i: {
  formId: string | null;
  rounds: readonly FeedbackRound[];
  /** The chosen form, or null when it does not exist. Not read when formId is null. */
  form: { archivedAt: Date | null } | null;
  /** The form is new on this job (create, or a change of form). */
  formChanged: boolean;
}): { formId: string | null; rounds: FeedbackRound[] } {
  const rounds = normaliseRounds(i.rounds);
  if (i.formId === null) return { formId: null, rounds };
  if (!i.form) throw new AppError('job.invalid_feedback_form', 'Choose a candidate feedback form that exists');
  if (i.formChanged && i.form.archivedAt) {
    throw new AppError('job.invalid_feedback_form', 'This feedback form is archived. Choose another, or restore it.');
  }
  if (!rounds.length) {
    throw new AppError('job.feedback_rounds_required', 'Choose at least one interview round that asks for feedback');
  }
  return { formId: i.formId, rounds };
}
