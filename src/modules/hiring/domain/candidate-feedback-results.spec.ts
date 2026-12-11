import {
  assertDateRange,
  feedbackCsv,
  feedbackSummary,
  inInterviewRange,
  responseRate,
  RESULTS_MIN_ANSWERS,
  type ResultRequest,
  type ResultVersion,
} from './candidate-feedback-results.js';

const V1: ResultVersion = {
  id: 'v1',
  version: 1,
  createdAt: new Date('2026-12-01T08:00:00Z'),
  form: { id: 'f1', name: 'Interview experience' },
  questions: [
    {
      id: 'q2',
      position: 2,
      text: 'What went well?',
      type: 'MULTI_CHOICE',
      choices: [
        { id: 'c3', text: 'On time' },
        { id: 'c4', text: 'Clear questions' },
      ],
    },
    {
      id: 'q1',
      position: 1,
      text: 'How was it?',
      type: 'SINGLE_CHOICE',
      choices: [
        { id: 'c1', text: 'Good' },
        { id: 'c2', text: 'Poor' },
      ],
    },
  ],
};
const V2: ResultVersion = { ...V1, id: 'v2', version: 2, createdAt: new Date('2026-12-05T08:00:00Z') };

const req = (over: Partial<ResultRequest> = {}): ResultRequest => ({
  status: 'ANSWERED',
  versionId: 'v1',
  submittedAt: new Date('2026-12-03T10:00:00Z'),
  interview: { round: 'TECHNICAL', startsAt: new Date('2026-12-02T20:30:00Z'), timezone: 'Asia/Dubai' },
  job: { code: 'JOB-0001', locationId: 'Dubai' },
  answers: [
    { questionId: 'q1', choiceId: 'c1' },
    { questionId: 'q2', choiceId: 'c3' },
    { questionId: 'q2', choiceId: 'c4' },
  ],
  ...over,
});

describe('BR-HIR-066 response rate', () => {
  it('is answered over the requests not skipped, as a whole percent', () => {
    expect(responseRate(10, 3, 1)).toBe(33);
    expect(responseRate(4, 4, 0)).toBe(100);
  });

  it('is null when nothing is left to answer', () => {
    expect(responseRate(0, 0, 0)).toBeNull();
    expect(responseRate(2, 0, 2)).toBeNull();
  });
});

describe('BR-HIR-066 interview date range', () => {
  it('compares days in the location calendar, both ends included', () => {
    // 20:30 UTC on 2 Dec is 3 Dec in Dubai.
    const at = new Date('2026-12-02T20:30:00Z');
    expect(inInterviewRange(at, 'Asia/Dubai', '2026-12-03', '2026-12-03')).toBe(true);
    expect(inInterviewRange(at, 'Asia/Dubai', undefined, '2026-12-02')).toBe(false);
    expect(inInterviewRange(at, 'UTC', undefined, '2026-12-02')).toBe(true);
    expect(inInterviewRange(at, 'Asia/Dubai')).toBe(true);
  });

  it('refuses a range that runs backwards', () => {
    expect(() => assertDateRange('2026-12-05', '2026-12-04')).toThrow(
      expect.objectContaining({ code: 'candidate_feedback.date_range' }),
    );
    expect(() => assertDateRange('2026-12-05', '2026-12-05')).not.toThrow();
    expect(() => assertDateRange(undefined, '2026-12-05')).not.toThrow();
  });
});

describe('BR-HIR-066 summary', () => {
  it('counts the requests by status and per choice, matched by id', () => {
    const s = feedbackSummary(
      [
        req(),
        req({ answers: [{ questionId: 'q1', choiceId: 'c2' }] }),
        req({ answers: [{ questionId: 'q1', choiceId: 'c1' }] }),
        req({ status: 'OPEN', answers: [] }),
        req({ status: 'SKIPPED', answers: [] }),
        req({ status: 'CLOSED', answers: [] }),
      ],
      [V1],
    );
    expect(s).toMatchObject({ requests: 6, open: 1, answered: 3, skipped: 1, closed: 1, responseRate: 60 });
    const [v] = s.versions;
    expect(v).toMatchObject({ versionId: 'v1', version: 1, answered: 3, shown: true });
    expect(v.questions.map((q) => q.id)).toEqual(['q1', 'q2']);
    expect(v.questions[0]).toMatchObject({
      answered: 3,
      choices: [
        { id: 'c1', count: 2 },
        { id: 'c2', count: 1 },
      ],
    });
    // An optional question left out counts only where it was answered.
    expect(v.questions[1]).toMatchObject({
      answered: 1,
      choices: [
        { id: 'c3', count: 1 },
        { id: 'c4', count: 1 },
      ],
    });
  });

  it('keeps versions apart, newest first, and lists only versions asked', () => {
    const s = feedbackSummary([req(), req({ versionId: 'v2' })], [V1, V2, { ...V2, id: 'v3', version: 3 }]);
    expect(s.versions.map((v) => v.versionId)).toEqual(['v2', 'v1']);
  });
});

describe('BR-HIR-063 small numbers', () => {
  it(`hides a version's counts below ${RESULTS_MIN_ANSWERS} answers`, () => {
    const s = feedbackSummary([req(), req(), req({ status: 'OPEN', answers: [] })], [V1]);
    const [v] = s.versions;
    expect(v).toMatchObject({ answered: 2, shown: false });
    expect(v.questions.every((q) => q.answered === null && q.choices.every((c) => c.count === null))).toBe(true);
    expect(s.answered).toBe(2);
  });
});

describe('BR-HIR-066 CSV', () => {
  it('writes one anonymous row per answered request, by interview date, a cell per question', () => {
    const early = { round: 'HR', startsAt: new Date('2026-11-20T06:00:00Z'), timezone: 'Asia/Kolkata' };
    const { header, rows } = feedbackCsv(
      [
        req(),
        req({ interview: early, answers: [{ questionId: 'q1', choiceId: 'c2' }] }),
        req(),
        req({ status: 'OPEN' }),
      ],
      [V1],
    );
    expect(header).toEqual([
      'Job',
      'Location',
      'Form',
      'Version',
      'Round',
      'Interview date',
      'Submitted',
      'Question 1',
      'Question 2',
    ]);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual([
      'JOB-0001',
      'Dubai',
      'Interview experience',
      '1',
      'HR',
      '2026-11-20',
      '2026-12-03',
      'How was it?: Poor',
      'What went well?: (no answer)',
    ]);
    expect(rows[1].slice(4)).toEqual([
      'Technical',
      '2026-12-03',
      '2026-12-03',
      'How was it?: Good',
      'What went well?: On time; Clear questions',
    ]);
  });

  it(`leaves out versions with fewer than ${RESULTS_MIN_ANSWERS} answers and pads shorter rows`, () => {
    const short: ResultVersion = { ...V2, questions: [V1.questions[1]] };
    const { header, rows } = feedbackCsv(
      [req(), req(), req(), req({ versionId: 'v2' }), req({ versionId: 'v2' })],
      [V1, short],
    );
    expect(rows).toHaveLength(3);
    expect(header).toHaveLength(9);
    expect(
      feedbackCsv([req({ versionId: 'v2' }), req({ versionId: 'v2' }), req({ versionId: 'v2' })], [short]).rows[0],
    ).toHaveLength(8);
  });

  it('has a header and no rows when nothing may be shown', () => {
    expect(feedbackCsv([req()], [V1]).rows).toEqual([]);
  });
});
