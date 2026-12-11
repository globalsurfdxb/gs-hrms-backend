import {
  assertCanResend,
  assertCanSkip,
  canResend,
  checkAnswers,
  cleanRemarks,
  feedbackLinkExpired,
  feedbackLinkLastDay,
  feedbackLinkWorks,
  feedbackState,
  feedbackVersionFor,
  type AskedQuestion,
} from './candidate-feedback-request.js';

const DUBAI = 'Asia/Dubai';
const ALL = ['SCREENING_CALL', 'TECHNICAL', 'HR', 'FINAL'] as const;
const code = (c: string, status?: number) => expect.objectContaining(status ? { code: c, status } : { code: c });

describe('BR-HIR-060 a feedback request on completing an interview', () => {
  const base = { form: { currentVersionId: 'v1' }, rounds: ALL, round: 'TECHNICAL' as const, candidateRemoved: false };

  it('asks with the form’s current version when the round is ticked', () => {
    expect(feedbackVersionFor(base)).toBe('v1');
  });

  it('asks nothing without a form, for a round not ticked, or for a removed candidate', () => {
    expect(feedbackVersionFor({ ...base, form: null })).toBeNull();
    expect(feedbackVersionFor({ ...base, form: { currentVersionId: null } })).toBeNull();
    expect(feedbackVersionFor({ ...base, rounds: ['HR', 'FINAL'] })).toBeNull();
    expect(feedbackVersionFor({ ...base, candidateRemoved: true })).toBeNull();
  });
});

describe('BR-HIR-061 the feedback link', () => {
  // 2026-12-01 23:30 in Dubai (UTC+4) is 19:30 UTC: the local day counts, not the UTC one.
  const issued = new Date('2026-12-01T19:30:00Z');

  it('works for 14 days from the day it was issued, in the interview’s calendar', () => {
    expect(feedbackLinkLastDay(issued, DUBAI)).toBe('2026-12-15');
    expect(feedbackLinkExpired(issued, DUBAI, new Date('2026-12-15T19:59:00Z'))).toBe(false);
    expect(feedbackLinkExpired(issued, DUBAI, new Date('2026-12-15T20:00:00Z'))).toBe(true);
  });

  it('works only while OPEN', () => {
    const now = new Date('2026-12-02T08:00:00Z');
    expect(feedbackLinkWorks({ status: 'OPEN', linkIssuedAt: issued }, DUBAI, now)).toBe(true);
    for (const status of ['ANSWERED', 'SKIPPED', 'CLOSED'] as const) {
      expect(feedbackLinkWorks({ status, linkIssuedAt: issued }, DUBAI, now)).toBe(false);
    }
  });

  it('shows an OPEN request past its last day as EXPIRED', () => {
    expect(feedbackState({ status: 'OPEN', linkIssuedAt: issued }, DUBAI, new Date('2026-12-10T00:00:00Z'))).toBe(
      'WAITING',
    );
    expect(feedbackState({ status: 'OPEN', linkIssuedAt: issued }, DUBAI, new Date('2026-12-20T00:00:00Z'))).toBe(
      'EXPIRED',
    );
    expect(feedbackState({ status: 'SKIPPED', linkIssuedAt: issued }, DUBAI)).toBe('SKIPPED');
  });

  it('may be sent again while OPEN, until 30 days after the interview (D6)', () => {
    const interview = { startsAt: new Date('2026-12-01T06:00:00Z'), timezone: DUBAI };
    const lastDay = new Date('2026-12-31T12:00:00Z');
    expect(() => assertCanResend({ status: 'OPEN' }, interview, lastDay)).not.toThrow();
    expect(canResend({ status: 'OPEN' }, interview, lastDay)).toBe(true);
    expect(() => assertCanResend({ status: 'OPEN' }, interview, new Date('2027-01-01T08:00:00Z'))).toThrow(
      code('candidate_feedback.resend_window', 409),
    );
    expect(() => assertCanResend({ status: 'ANSWERED' }, interview, lastDay)).toThrow(
      code('candidate_feedback.not_open', 409),
    );
    expect(canResend({ status: 'SKIPPED' }, interview, lastDay)).toBe(false);
  });

  it('may be skipped only while OPEN', () => {
    expect(() => assertCanSkip({ status: 'OPEN' })).not.toThrow();
    expect(() => assertCanSkip({ status: 'CLOSED' })).toThrow(code('candidate_feedback.not_open', 409));
  });
});

describe('BR-HIR-062 the candidate’s answers', () => {
  const single: AskedQuestion = {
    id: 'q1',
    type: 'SINGLE_CHOICE',
    required: true,
    minPicks: null,
    maxPicks: null,
    choices: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
  };
  const multi: AskedQuestion = {
    id: 'q2',
    type: 'MULTI_CHOICE',
    required: false,
    minPicks: 2,
    maxPicks: 3,
    choices: [{ id: 'd' }, { id: 'e' }, { id: 'f' }, { id: 'g' }],
  };
  const problems = (given: { questionId: string; choiceIds: string[] }[]) => {
    try {
      checkAnswers([single, multi], given);
      return [];
    } catch (e) {
      expect(e).toMatchObject({ code: 'feedback_link.invalid_answers', status: 400 });
      return (e as { details: { questions: unknown[] } }).details.questions;
    }
  };

  it('returns the picks to store', () => {
    expect(
      checkAnswers(
        [single, multi],
        [
          { questionId: 'q1', choiceIds: ['b'] },
          { questionId: 'q2', choiceIds: ['d', 'f', 'd'] },
        ],
      ),
    ).toEqual([
      { questionId: 'q1', choiceId: 'b' },
      { questionId: 'q2', choiceId: 'd' },
      { questionId: 'q2', choiceId: 'f' },
    ]);
  });

  it('leaves an optional question unanswered', () => {
    expect(checkAnswers([single, multi], [{ questionId: 'q1', choiceIds: ['a'] }])).toHaveLength(1);
  });

  it('lists every problem by question', () => {
    expect(problems([])).toEqual([{ questionId: 'q1', problem: 'required' }]);
    expect(problems([{ questionId: 'q1', choiceIds: ['a', 'b'] }])).toEqual([
      { questionId: 'q1', problem: 'one_choice' },
    ]);
    expect(
      problems([
        { questionId: 'q1', choiceIds: ['a'] },
        { questionId: 'q2', choiceIds: ['d'] },
      ]),
    ).toEqual([{ questionId: 'q2', problem: 'too_few' }]);
    expect(
      problems([
        { questionId: 'q1', choiceIds: ['a'] },
        { questionId: 'q2', choiceIds: ['d', 'e', 'f', 'g'] },
      ]),
    ).toEqual([{ questionId: 'q2', problem: 'too_many' }]);
  });

  it('refuses a choice of another question, an unknown question and a question answered twice', () => {
    expect(problems([{ questionId: 'q1', choiceIds: ['d'] }])).toEqual([
      { questionId: 'q1', problem: 'unknown_choice' },
    ]);
    expect(
      problems([
        { questionId: 'q1', choiceIds: ['a'] },
        { questionId: 'qx', choiceIds: ['a'] },
        { questionId: 'q1', choiceIds: ['b'] },
      ]),
    ).toEqual([
      { questionId: 'qx', problem: 'unknown_question' },
      { questionId: 'q1', problem: 'answered_twice' },
    ]);
  });

  it('keeps remarks as plain text: line breaks kept, control characters removed, trimmed, at most 1,000', () => {
    expect(cleanRemarks('  Friendly panel.\r\nOn time.\u0007\t  ')).toBe('Friendly panel.\nOn time.');
    expect(cleanRemarks('a\n\n\n\nb')).toBe('a\n\nb');
    expect(cleanRemarks('   ')).toBeNull();
    expect(cleanRemarks(undefined)).toBeNull();
    expect(cleanRemarks('x'.repeat(1000))).toHaveLength(1000);
    expect(() => cleanRemarks('x'.repeat(1001))).toThrow(code('feedback_link.remarks_too_long', 400));
  });
});
