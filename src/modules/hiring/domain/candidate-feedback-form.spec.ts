import {
  assertCanArchive,
  assertCanDelete,
  assertCanRestore,
  assertNotArchived,
  checkForm,
  checkJobFeedback,
  type FormInput,
  type QuestionInput,
} from './candidate-feedback-form.js';

const single = (over: Partial<QuestionInput> = {}): QuestionInput => ({
  text: 'How was the interview scheduled?',
  type: 'SINGLE_CHOICE',
  required: true,
  choices: ['Well', 'Could be better'],
  ...over,
});
const form = (over: Partial<FormInput> = {}): FormInput => ({
  name: 'Interview experience',
  remarksLabel: 'Final remarks',
  questions: [single()],
  ...over,
});
const code = (c: string) => expect.objectContaining({ code: c });

describe('BR-HIR-057 candidate feedback form shape', () => {
  it('accepts a valid form and cleans the text to one line', () => {
    const f = checkForm(
      form({
        name: '  Interview\n experience ',
        questions: [single({ text: 'How was\tit?', choices: [' Good ', 'Bad'] })],
      }),
    );
    expect(f.name).toBe('Interview experience');
    expect(f.questions[0]).toEqual({
      text: 'How was it?',
      type: 'SINGLE_CHOICE',
      required: true,
      minPicks: null,
      maxPicks: null,
      choices: ['Good', 'Bad'],
    });
  });

  it('needs 1–15 questions and 2–10 choices', () => {
    expect(() => checkForm(form({ questions: [] }))).toThrow(code('candidate_feedback_form.invalid'));
    const many = Array.from({ length: 16 }, (_, i) => single({ text: `Question number ${i}` }));
    expect(() => checkForm(form({ questions: many }))).toThrow(code('candidate_feedback_form.invalid'));
    expect(() => checkForm(form({ questions: [single({ choices: ['Only'] })] }))).toThrow(
      code('candidate_feedback_form.invalid'),
    );
    const eleven = Array.from({ length: 11 }, (_, i) => `Choice ${i}`);
    expect(() => checkForm(form({ questions: [single({ choices: eleven })] }))).toThrow(
      code('candidate_feedback_form.invalid'),
    );
  });

  it('refuses a choice given twice (ignoring case) and a question asked twice', () => {
    expect(() => checkForm(form({ questions: [single({ choices: ['Yes', 'yes '] })] }))).toThrow(
      expect.objectContaining({ code: 'candidate_feedback_form.invalid', details: { path: 'questions.0.choices.1' } }),
    );
    expect(() => checkForm(form({ questions: [single(), single()] }))).toThrow(code('candidate_feedback_form.invalid'));
  });

  it('allows min / max picks on multiple choice only, within 1 ≤ min ≤ max ≤ choices', () => {
    expect(() => checkForm(form({ questions: [single({ minPicks: 1 })] }))).toThrow(
      code('candidate_feedback_form.invalid'),
    );
    const multi = (minPicks: number | null, maxPicks: number | null) =>
      single({ type: 'MULTI_CHOICE', choices: ['A', 'B', 'C'], minPicks, maxPicks });
    expect(checkForm(form({ questions: [multi(1, 3)] })).questions[0]).toMatchObject({ minPicks: 1, maxPicks: 3 });
    expect(checkForm(form({ questions: [multi(null, null)] })).questions[0]).toMatchObject({ minPicks: null });
    expect(() => checkForm(form({ questions: [multi(2, 1)] }))).toThrow(code('candidate_feedback_form.invalid'));
    expect(() => checkForm(form({ questions: [multi(null, 4)] }))).toThrow(code('candidate_feedback_form.invalid'));
    expect(() => checkForm(form({ questions: [multi(0, null)] }))).toThrow(code('candidate_feedback_form.invalid'));
  });

  it('checks the name and the final remarks label lengths', () => {
    expect(() => checkForm(form({ name: 'ab' }))).toThrow(code('candidate_feedback_form.invalid'));
    expect(() => checkForm(form({ remarksLabel: ' x ' }))).toThrow(code('candidate_feedback_form.invalid'));
  });
});

describe('BR-HIR-058 candidate feedback form life cycle', () => {
  const live = { isDefault: false, archivedAt: null };
  const archived = { isDefault: false, archivedAt: new Date() };

  it('never archives the default, nor an archived form', () => {
    expect(() => assertCanArchive({ ...live, isDefault: true })).toThrow(code('candidate_feedback_form.default'));
    expect(() => assertCanArchive(archived)).toThrow(code('candidate_feedback_form.archived'));
    expect(() => assertCanArchive(live)).not.toThrow();
  });

  it('restores only an archived form, and changes only a live one', () => {
    expect(() => assertCanRestore(live)).toThrow(code('candidate_feedback_form.not_archived'));
    expect(() => assertCanRestore(archived)).not.toThrow();
    expect(() => assertNotArchived(archived)).toThrow(code('candidate_feedback_form.archived'));
  });

  it('deletes only a form nothing used, never the default (D9)', () => {
    expect(() => assertCanDelete(live, { jobs: 0, requests: 0 })).not.toThrow();
    expect(() => assertCanDelete(live, { jobs: 1, requests: 0 })).toThrow(
      expect.objectContaining({ code: 'candidate_feedback_form.in_use', details: { jobs: 1, requests: 0 } }),
    );
    expect(() => assertCanDelete(live, { jobs: 0, requests: 2 })).toThrow(code('candidate_feedback_form.in_use'));
    expect(() => assertCanDelete({ isDefault: true }, { jobs: 0, requests: 0 })).toThrow(
      code('candidate_feedback_form.default'),
    );
  });
});

describe('BR-HIR-059 candidate feedback form on a job', () => {
  const live = { archivedAt: null };
  const archived = { archivedAt: new Date() };

  it('keeps the rounds in the interview order, without repeats', () => {
    expect(checkJobFeedback({ formId: 'f', rounds: ['FINAL', 'HR', 'FINAL'], form: live, formChanged: true })).toEqual({
      formId: 'f',
      rounds: ['HR', 'FINAL'],
    });
  });

  it('allows no form, with any rounds kept for later', () => {
    expect(checkJobFeedback({ formId: null, rounds: [], form: null, formChanged: true })).toEqual({
      formId: null,
      rounds: [],
    });
  });

  it('needs a form that exists, not archived when newly chosen, and at least one round', () => {
    expect(() => checkJobFeedback({ formId: 'f', rounds: ['HR'], form: null, formChanged: true })).toThrow(
      code('job.invalid_feedback_form'),
    );
    expect(() => checkJobFeedback({ formId: 'f', rounds: ['HR'], form: archived, formChanged: true })).toThrow(
      code('job.invalid_feedback_form'),
    );
    // A job keeps an archived form it already had (D9).
    expect(checkJobFeedback({ formId: 'f', rounds: ['HR'], form: archived, formChanged: false }).formId).toBe('f');
    expect(() => checkJobFeedback({ formId: 'f', rounds: [], form: live, formChanged: false })).toThrow(
      code('job.feedback_rounds_required'),
    );
  });
});
