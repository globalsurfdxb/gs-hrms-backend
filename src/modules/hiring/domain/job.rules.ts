import { AppError, conflict } from '../../../shared/errors/app-error.js';
import { normaliseRounds, type FeedbackRound } from './candidate-feedback-form.js';

/* Pure business rules for jobs — no Nest, no Prisma. Unit-tested in job.rules.spec.ts.
   Rule ids refer to docs/modules/hiring.md. Source of behaviour: gs-hrms lib/hiringStore.ts (createJob,
   setJobStatus, setJobRecruiter), app/hiring/jobs/[id]/page.tsx (which status buttons exist) and
   components/hiring/HiringForms.tsx (JobForm validation). */

export type JobStatus = 'DRAFT' | 'OPEN' | 'ON_HOLD' | 'CLOSED' | 'FILLED';

/** People may only move a job along these; FILLED (and back to OPEN) is set by the system from filled/positions. */
export type JobAction = 'open' | 'hold' | 'resume' | 'close' | 'reopen';

const ACTIONS: Record<JobAction, { from: readonly JobStatus[]; to: JobStatus; verb: string }> = {
  open: { from: ['DRAFT'], to: 'OPEN', verb: 'opened' },
  hold: { from: ['OPEN'], to: 'ON_HOLD', verb: 'held' },
  resume: { from: ['ON_HOLD'], to: 'OPEN', verb: 'resumed' },
  close: { from: ['OPEN', 'ON_HOLD'], to: 'CLOSED', verb: 'closed' },
  reopen: { from: ['CLOSED'], to: 'OPEN', verb: 'reopened' },
};

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  DRAFT: 'Draft',
  OPEN: 'Open',
  ON_HOLD: 'On Hold',
  CLOSED: 'Closed',
  FILLED: 'Filled',
};

/** BR-HIR-006: the status after a person's action, or 409. Reopen only while positions are left to fill. */
export function jobStatusAfter(
  action: JobAction,
  job: { status: JobStatus; filled: number; positions: number },
): { status: JobStatus; verb: string } {
  const rule = ACTIONS[action];
  if (!rule.from.includes(job.status)) {
    throw conflict(
      'job.invalid_transition',
      `A ${JOB_STATUS_LABEL[job.status].toLowerCase()} job cannot be ${rule.verb}`,
    );
  }
  if (action === 'reopen' && job.filled >= job.positions) {
    throw conflict('job.no_open_positions', 'Every position is filled; the job cannot be reopened');
  }
  return { status: rule.to, verb: rule.verb };
}

/** BR-HIR-051 (Q15, 2026-12-07): a job taking applications (OPEN or ON_HOLD) closes by itself once its closing date —
    the last day, YYYY-MM-DD — is before today in the location's timezone. */
export const jobClosingPassed = (j: { status: JobStatus; closingDay: string }, today: string): boolean =>
  (j.status === 'OPEN' || j.status === 'ON_HOLD') && j.closingDay < today;

/** BR-HIR-051: open, resume or reopen only with a closing date of today or later — otherwise the job would close again
    within the hour. A draft or a job on hold gets a new date by editing it; a closed one with its reopen. */
export function assertClosingDateAhead(action: JobAction, closingDay: string, today: string): void {
  if ((action === 'open' || action === 'resume' || action === 'reopen') && closingDay < today) {
    throw conflict(
      'job.closing_date_passed',
      action === 'reopen'
        ? 'The closing date has passed. Reopen it with a new closing date.'
        : 'The closing date has passed. Change the closing date first.',
    );
  }
}

/** The status buttons to show for a job (the frontend's job page). */
export const allowedJobActions = (job: { status: JobStatus; filled: number; positions: number }): JobAction[] =>
  (Object.keys(ACTIONS) as JobAction[]).filter(
    (a) => ACTIONS[a].from.includes(job.status) && (a !== 'reopen' || job.filled < job.positions),
  );

/** BR-HIR-005: a job only from an APPROVED requisition that has no job yet. */
export function assertCanCreateJob(requisition: { status: string; hasJob: boolean }): void {
  if (requisition.status !== 'APPROVED') {
    throw conflict('job.requisition_not_approved', 'A job can only be created from an approved requisition');
  }
  if (requisition.hasJob) throw conflict('job.already_exists', 'This requisition already has a job');
}

export interface JobInputCheck {
  description: string;
  skills: string[];
  expMin: number;
  expMax: number;
  panelIds: string[];
}

/** BR-HIR-005: description, at least one skill, 0 ≤ expMin ≤ expMax, at least one interviewer. Returns the input
    with skills trimmed and de-duplicated (case-insensitive) and the panel de-duplicated. */
export function checkJobInput(i: JobInputCheck): JobInputCheck {
  const description = i.description.trim();
  if (!description) throw new AppError('job.description_required', 'Add a job description');
  const seen = new Set<string>();
  const skills = i.skills
    .map((s) => s.trim())
    .filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
  if (!skills.length) throw new AppError('job.skills_required', 'List at least one key skill');
  if (i.expMin < 0 || i.expMax < i.expMin) {
    throw new AppError('job.invalid_experience', 'The experience maximum is below the minimum');
  }
  const panelIds = [...new Set(i.panelIds)];
  if (!panelIds.length) throw new AppError('job.panel_required', 'Add at least one interviewer');
  return { description, skills, expMin: i.expMin, expMax: i.expMax, panelIds };
}

/** History text, as the frontend writes it. */
export const jobHistory = {
  created: (requisitionCode: string, status: JobStatus) =>
    `Job created from ${requisitionCode} as ${JOB_STATUS_LABEL[status]}`,
  status: (from: JobStatus, to: JobStatus) =>
    `Status changed from ${JOB_STATUS_LABEL[from]} to ${JOB_STATUS_LABEL[to]}`,
  recruiter: (from: string | null, to: string) =>
    from ? `Recruiter changed from ${from} to ${to}` : `${to} chosen as the recruiter`,
  /** BR-HIR-073: the TA Manager is the recruiter until they choose another. */
  handedOver: (taManager: string) =>
    `Handed to ${taManager} (Talent Acquisition Manager), the recruiter until they choose another`,
  autoClosed: (from: JobStatus, closingDay: string) =>
    `Closed automatically from ${JOB_STATUS_LABEL[from]}: the closing date ${closingDay} has passed`,
  reopenedUntil: (closingDay: string) => `Status changed from Closed to Open, closing date moved to ${closingDay}`,
};

/** What can be changed on a job after it is created (BR-HIR-048). Title, company, department, location, positions,
    budget and hiring manager stay with the requisition; the recruiter has its own route, the status its actions. */
export interface JobEditable {
  designationId: string | null;
  description: string;
  skills: string[];
  expMin: number;
  expMax: number;
  qualifications: string;
  /** Sorted, so the same people in another order is no change. */
  panelIds: string[];
  referralEligible: boolean;
  /** BR-HIR-067: shown on the public careers page while OPEN and before the closing date. */
  listed: boolean;
  /** YYYY-MM-DD */
  closingDate: string;
  /** BR-HIR-059: the candidate feedback form (null = none) and the rounds that ask, in interview order. */
  candidateFeedbackFormId: string | null;
  candidateFeedbackRounds: FeedbackRound[];
}

export type JobEdit = Partial<JobEditable>;

const JOB_FIELD_LABEL: Record<keyof JobEditable, string> = {
  designationId: 'designation',
  description: 'description',
  skills: 'key skills',
  expMin: 'experience',
  expMax: 'experience',
  qualifications: 'qualifications',
  panelIds: 'interviewers',
  referralEligible: 'referral eligibility',
  listed: 'careers page listing',
  closingDate: 'closing date',
  candidateFeedbackFormId: 'candidate feedback form',
  candidateFeedbackRounds: 'candidate feedback rounds',
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** BR-HIR-048 (Q14): a job is changed while DRAFT, OPEN or ON_HOLD — not once CLOSED or FILLED (reopen first). The
    edit is laid over the current values (left out = unchanged) and checked like a new job (BR-HIR-005). The
    designation is fixed once someone was hired on the job (their offer and employee record carry it). */
export function applyJobEdit(
  job: { status: JobStatus; filled: number },
  before: JobEditable,
  e: JobEdit,
): { after: JobEditable; changed: (keyof JobEditable)[]; history: string } {
  if (job.status === 'CLOSED' || job.status === 'FILLED') {
    throw conflict('job.not_editable', `A ${JOB_STATUS_LABEL[job.status].toLowerCase()} job cannot be changed`);
  }
  const checked = checkJobInput({
    description: e.description ?? before.description,
    skills: e.skills ?? before.skills,
    expMin: e.expMin ?? before.expMin,
    expMax: e.expMax ?? before.expMax,
    panelIds: e.panelIds ?? before.panelIds,
  });
  const after: JobEditable = {
    designationId: e.designationId === undefined ? before.designationId : e.designationId,
    description: checked.description,
    skills: checked.skills,
    expMin: checked.expMin,
    expMax: checked.expMax,
    qualifications: e.qualifications === undefined ? before.qualifications : e.qualifications.trim(),
    panelIds: [...checked.panelIds].sort(),
    referralEligible: e.referralEligible ?? before.referralEligible,
    listed: e.listed ?? before.listed,
    closingDate: e.closingDate ?? before.closingDate,
    candidateFeedbackFormId:
      e.candidateFeedbackFormId === undefined ? before.candidateFeedbackFormId : e.candidateFeedbackFormId,
    candidateFeedbackRounds: normaliseRounds(e.candidateFeedbackRounds ?? before.candidateFeedbackRounds),
  };
  const was = {
    ...before,
    panelIds: [...before.panelIds].sort(),
    candidateFeedbackRounds: normaliseRounds(before.candidateFeedbackRounds),
  };
  const changed = (Object.keys(after) as (keyof JobEditable)[]).filter((k) => !same(after[k], was[k]));
  if (changed.includes('designationId') && job.filled > 0) {
    throw conflict('job.designation_locked', 'The designation cannot change once someone was hired on this job');
  }
  const labels = [...new Set(changed.map((k) => JOB_FIELD_LABEL[k]))];
  return { after, changed, history: labels.length ? `Details changed: ${labels.join(', ')}` : '' };
}
