import { AppError } from '../../../shared/errors/app-error.js';
import {
  allowedJobActions,
  applyJobEdit,
  assertCanCreateJob,
  assertClosingDateAhead,
  checkJobInput,
  jobClosingPassed,
  jobHistory,
  jobStatusAfter,
  type JobAction,
  type JobEditable,
  type JobInputCheck,
  type JobStatus,
} from './job.rules.js';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as AppError).code;
  }
  return 'no error';
};
const job = (status: JobStatus, filled = 0, positions = 2) => ({ status, filled, positions });

describe('BR-HIR-005 creating a job', () => {
  it('needs an approved requisition without a job', () => {
    expect(() => assertCanCreateJob({ status: 'APPROVED', hasJob: false })).not.toThrow();
    expect(code(() => assertCanCreateJob({ status: 'ON_HOLD', hasJob: false }))).toBe('job.requisition_not_approved');
    expect(code(() => assertCanCreateJob({ status: 'APPROVED', hasJob: true }))).toBe('job.already_exists');
  });

  const ok: JobInputCheck = {
    description: ' Design client networks. ',
    skills: ['Cisco', ' cisco ', 'SD-WAN', ''],
    expMin: 2,
    expMax: 6,
    panelIds: ['a', 'b', 'a'],
  };

  it('trims and de-duplicates skills and the panel', () => {
    expect(checkJobInput(ok)).toEqual({
      description: 'Design client networks.',
      skills: ['Cisco', 'SD-WAN'],
      expMin: 2,
      expMax: 6,
      panelIds: ['a', 'b'],
    });
  });

  it.each([
    [{ description: '  ' }, 'job.description_required'],
    [{ skills: [' ', ''] }, 'job.skills_required'],
    [{ expMin: 5, expMax: 3 }, 'job.invalid_experience'],
    [{ expMin: -1 }, 'job.invalid_experience'],
    [{ panelIds: [] }, 'job.panel_required'],
  ])('refuses %j', (patch, expected) => {
    expect(code(() => checkJobInput({ ...ok, ...patch }))).toBe(expected);
  });
});

describe('BR-HIR-006 job status', () => {
  it.each([
    ['open', 'DRAFT', 'OPEN'],
    ['hold', 'OPEN', 'ON_HOLD'],
    ['resume', 'ON_HOLD', 'OPEN'],
    ['close', 'OPEN', 'CLOSED'],
    ['close', 'ON_HOLD', 'CLOSED'],
    ['reopen', 'CLOSED', 'OPEN'],
  ] as [JobAction, JobStatus, JobStatus][])('%s: %s → %s', (action, from, to) => {
    expect(jobStatusAfter(action, job(from)).status).toBe(to);
  });

  it.each([
    ['open', 'OPEN'],
    ['hold', 'DRAFT'],
    ['close', 'DRAFT'],
    ['resume', 'OPEN'],
    ['reopen', 'OPEN'],
    ['hold', 'FILLED'],
    ['close', 'FILLED'],
  ] as [JobAction, JobStatus][])('refuses %s from %s', (action, from) => {
    expect(code(() => jobStatusAfter(action, job(from)))).toBe('job.invalid_transition');
  });

  it('refuses to reopen when every position is filled', () => {
    expect(code(() => jobStatusAfter('reopen', job('CLOSED', 2, 2)))).toBe('job.no_open_positions');
  });

  it('lists the buttons the job page shows', () => {
    expect(allowedJobActions(job('DRAFT'))).toEqual(['open']);
    expect(allowedJobActions(job('OPEN'))).toEqual(['hold', 'close']);
    expect(allowedJobActions(job('ON_HOLD'))).toEqual(['resume', 'close']);
    expect(allowedJobActions(job('CLOSED'))).toEqual(['reopen']);
    expect(allowedJobActions(job('CLOSED', 2, 2))).toEqual([]);
    expect(allowedJobActions(job('FILLED', 2, 2))).toEqual([]);
  });

  it('writes history the way the frontend shows it', () => {
    expect(jobHistory.status('OPEN', 'ON_HOLD')).toBe('Status changed from Open to On Hold');
    expect(jobHistory.created('REQ-0001', 'DRAFT')).toBe('Job created from REQ-0001 as Draft');
  });
});

describe('BR-HIR-048 changing a job', () => {
  const before: JobEditable = {
    designationId: 'd1',
    description: 'Run client networks',
    skills: ['Cisco'],
    expMin: 2,
    expMax: 6,
    qualifications: '',
    panelIds: ['b', 'a'],
    referralEligible: true,
    listed: false,
    closingDate: '2026-12-31',
    candidateFeedbackFormId: null,
    candidateFeedbackRounds: ['SCREENING_CALL', 'TECHNICAL', 'HR', 'FINAL'],
  };
  const open = { status: 'OPEN' as const, filled: 0 };

  it('lists only real changes and names them in the History line', () => {
    const r = applyJobEdit(open, before, {
      panelIds: ['a', 'b'],
      closingDate: '2027-01-31',
      skills: ['Cisco', ' cisco ', 'SD-WAN'],
      expMax: 8,
    });
    expect(r.changed).toEqual(['skills', 'expMax', 'closingDate']);
    expect(r.after.skills).toEqual(['Cisco', 'SD-WAN']);
    expect(r.history).toBe('Details changed: key skills, experience, closing date');
    expect(applyJobEdit(open, before, { description: ' Run client networks ' }).changed).toEqual([]);
  });

  it('BR-HIR-067: turning the careers page listing on or off is a job detail', () => {
    const r = applyJobEdit(open, before, { listed: true });
    expect(r.after.listed).toBe(true);
    expect(r.history).toBe('Details changed: careers page listing');
    expect(applyJobEdit(open, before, { listed: false }).changed).toEqual([]);
  });

  it('checks the edit like a new job, and only while DRAFT, OPEN or ON_HOLD', () => {
    expect(() => applyJobEdit(open, before, { expMin: 7 })).toThrow(/below the minimum/);
    expect(() => applyJobEdit(open, before, { panelIds: [] })).toThrow(/interviewer/);
    expect(() => applyJobEdit({ status: 'CLOSED', filled: 0 }, before, { expMax: 7 })).toThrow(/closed job/);
    expect(() => applyJobEdit({ status: 'FILLED', filled: 1 }, before, { expMax: 7 })).toThrow(/filled job/);
    expect(() => applyJobEdit({ status: 'ON_HOLD', filled: 0 }, before, { expMax: 7 })).not.toThrow();
  });

  it('BR-HIR-059: names a change of the candidate feedback form or its rounds; the same rounds reordered are no change', () => {
    const r = applyJobEdit(open, before, { candidateFeedbackFormId: 'f1', candidateFeedbackRounds: ['FINAL', 'HR'] });
    expect(r.changed).toEqual(['candidateFeedbackFormId', 'candidateFeedbackRounds']);
    expect(r.after.candidateFeedbackRounds).toEqual(['HR', 'FINAL']);
    expect(r.history).toBe('Details changed: candidate feedback form, candidate feedback rounds');
    expect(
      applyJobEdit(open, before, { candidateFeedbackRounds: ['FINAL', 'HR', 'TECHNICAL', 'SCREENING_CALL'] }).changed,
    ).toEqual([]);
  });

  it('keeps the designation once someone was hired on the job', () => {
    expect(() => applyJobEdit({ status: 'OPEN', filled: 1 }, before, { designationId: 'd2' })).toThrow(
      /designation cannot change/,
    );
    expect(() => applyJobEdit({ status: 'OPEN', filled: 1 }, before, { closingDate: '2027-02-01' })).not.toThrow();
  });
});

describe('BR-HIR-051 jobs close after their closing date', () => {
  it('closes an OPEN or ON_HOLD job the day after its closing date, in the location', () => {
    expect(jobClosingPassed({ status: 'OPEN', closingDay: '2027-01-15' }, '2027-01-15')).toBe(false);
    expect(jobClosingPassed({ status: 'OPEN', closingDay: '2027-01-15' }, '2027-01-16')).toBe(true);
    expect(jobClosingPassed({ status: 'ON_HOLD', closingDay: '2027-01-15' }, '2027-01-16')).toBe(true);
    for (const status of ['DRAFT', 'CLOSED', 'FILLED'] as const)
      expect(jobClosingPassed({ status, closingDay: '2027-01-15' }, '2027-02-01')).toBe(false);
  });

  it('opens, resumes and reopens only with a closing date of today or later', () => {
    for (const a of ['open', 'resume', 'reopen'] as const) {
      expect(code(() => assertClosingDateAhead(a, '2027-01-15', '2027-01-15'))).toBe('no error');
      expect(code(() => assertClosingDateAhead(a, '2027-01-14', '2027-01-15'))).toBe('job.closing_date_passed');
    }
    expect(code(() => assertClosingDateAhead('hold', '2027-01-14', '2027-01-15'))).toBe('no error');
    expect(code(() => assertClosingDateAhead('close', '2027-01-14', '2027-01-15'))).toBe('no error');
  });

  it('says why in the History', () => {
    expect(jobHistory.autoClosed('ON_HOLD', '2027-01-15')).toBe(
      'Closed automatically from On Hold: the closing date 2027-01-15 has passed',
    );
  });
});
