/* Hiring dashboard and reports (step 9a, BR-HIR-044…046): the figures of `app/hiring/dashboard/page.tsx` and
   `app/hiring/reports/page.tsx`, worked out from the facts the repository loaded — already scoped and narrowed to a
   location there (security rule 8), so nothing here decides who sees what. Pure: no Nest, no Prisma. Days are counted
   in the job location's timezone. */

import { CANDIDATE_SOURCES } from './candidate.rules.js';
import { todayIn } from '../../../shared/time/calendar-day.js';

export const STAGE_ORDER = ['APPLIED', 'SCREENING', 'TECHNICAL_INTERVIEW', 'HR_INTERVIEW', 'OFFER', 'HIRED'] as const;
export type ReportStage = (typeof STAGE_ORDER)[number];

export interface PersonFact {
  id: string;
  employeeCode: string;
  fullName: string;
}

export interface JobFact {
  id: string;
  code: string;
  title: string;
  status: 'DRAFT' | 'OPEN' | 'ON_HOLD' | 'CLOSED' | 'FILLED';
  positions: number;
  filled: number;
  createdAt: Date;
  department: string;
  timezone: string;
  recruiter: PersonFact | null;
  hiringManager: PersonFact;
}

export interface OfferFact {
  id: string;
  code: string;
  status: 'DRAFT' | 'SENT' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED';
  expiryDate: Date;
  joiningDate: Date;
  respondedAt: Date | null;
  employeeId: string | null;
}

export interface ApplicationFact {
  id: string;
  jobId: string;
  candidateId: string;
  candidateName: string;
  source: string;
  stage: ReportStage;
  exit: 'REJECTED' | 'WITHDRAWN' | 'ON_HOLD' | null;
  exitReason: string | null;
  appliedAt: Date;
  /** Every stage or exit the history ever entered (`to` of each line). */
  reached: string[];
  /** A SCHEDULED interview exists. */
  interviewBooked: boolean;
  offer: OfferFact | null;
}

const order = (s: string) => STAGE_ORDER.indexOf(s as ReportStage);
const DAY = 86_400_000;

/** Whole days from one calendar day (YYYY-MM-DD) to another. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/** The calendar day of an instant in a timezone. */
export const dayIn = (at: Date, timezone: string): string => todayIn(timezone, at);

/** A date column (stored at midnight UTC) as its calendar day. */
const dateDay = (d: Date) => d.toISOString().slice(0, 10);

/** BR-HIR-044: a candidate has reached a stage when their history ever entered it, or they sit at or beyond it. */
export const reached = (a: ApplicationFact, stage: ReportStage): boolean =>
  a.reached.includes(stage) || order(a.stage) >= order(stage);

/** BR-HIR-044: "interviewed" = reached the technical or the HR interview. */
export const interviewed = (a: ApplicationFact): boolean =>
  reached(a, 'TECHNICAL_INTERVIEW') || a.reached.includes('HR_INTERVIEW');

/** Still in the pipeline: not closed out and not hired (frontend `isActiveApp`). */
export const isActive = (a: ApplicationFact): boolean => !a.exit && a.stage !== 'HIRED';

/** BR-HIR-044: an offer counts as answered when accepted, declined, expired, or sent and past its expiry date (not yet
    marked by the nightly job, BR-HIR-050). */
export function answered(o: OfferFact, today: string): boolean {
  return (
    o.status === 'ACCEPTED' ||
    o.status === 'DECLINED' ||
    o.status === 'EXPIRED' ||
    (o.status === 'SENT' && dateDay(o.expiryDate) < today)
  );
}

/** BR-HIR-044: days from applying to accepting the offer, in the job location's timezone; null when not accepted. */
export function daysToHire(a: ApplicationFact, timezone: string): number | null {
  const o = a.offer;
  if (!o || o.status !== 'ACCEPTED' || !o.respondedAt) return null;
  return daysBetween(dayIn(a.appliedAt, timezone), dayIn(o.respondedAt, timezone));
}

const average = (xs: number[]): number | null =>
  xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null;

export const funnel = (apps: readonly ApplicationFact[]) =>
  STAGE_ORDER.map((stage) => ({ stage, count: apps.filter((a) => reached(a, stage)).length }));

/* ------------------------------------------------------------------------------------------------ dashboard */

export interface OfferFigures {
  pending: number;
  answered: number;
  accepted: number;
  /** Accepted ÷ answered, as a whole percent; null before any answer. */
  acceptanceRate: number | null;
  /** Average days from applying to accepting; null before any acceptance. */
  averageDaysToHire: number | null;
  expiring: { application: ApplicationFact; offer: OfferFact; daysLeft: number }[];
  readyToOnboard: { application: ApplicationFact; offer: OfferFact }[];
}

/** BR-HIR-045: the dashboard's offer figures. "Expiring" = SENT with 3 days or less left (from yesterday on, as the
    frontend); "ready to onboard" = ACCEPTED with no employee yet. */
export function offerFigures(jobs: readonly JobFact[], apps: readonly ApplicationFact[], now: Date): OfferFigures {
  const tz = new Map(jobs.map((j) => [j.id, j.timezone]));
  const withOffer = apps.filter((a) => a.offer);
  const today = (a: ApplicationFact) => todayIn(tz.get(a.jobId) ?? 'UTC', now);
  const done = withOffer.filter((a) => answered(a.offer!, today(a)));
  const accepted = withOffer.filter((a) => a.offer!.status === 'ACCEPTED');
  const times = accepted.map((a) => daysToHire(a, tz.get(a.jobId) ?? 'UTC')).filter((d): d is number => d !== null);
  return {
    pending: withOffer.filter((a) => a.offer!.status === 'DRAFT' || a.offer!.status === 'SENT').length,
    answered: done.length,
    accepted: accepted.length,
    acceptanceRate: done.length ? Math.round((accepted.length / done.length) * 100) : null,
    averageDaysToHire: average(times),
    expiring: withOffer
      .filter((a) => a.offer!.status === 'SENT' || a.offer!.status === 'EXPIRED')
      .map((a) => ({ application: a, offer: a.offer!, daysLeft: daysBetween(today(a), dateDay(a.offer!.expiryDate)) }))
      .filter((x) => x.daysLeft <= 3 && x.daysLeft >= -1)
      .sort((x, y) => x.daysLeft - y.daysLeft),
    readyToOnboard: accepted
      .filter((a) => !a.offer!.employeeId)
      .map((a) => ({ application: a, offer: a.offer! }))
      .sort((x, y) => x.offer.joiningDate.getTime() - y.offer.joiningDate.getTime()),
  };
}

/** BR-HIR-045: people past screening with no interview booked, furthest along first (frontend "Waiting for an
    interview"). */
export const waitingForInterview = (apps: readonly ApplicationFact[]) =>
  apps
    .filter(
      (a) => !a.exit && ['SCREENING', 'TECHNICAL_INTERVIEW', 'HR_INTERVIEW'].includes(a.stage) && !a.interviewBooked,
    )
    .sort((a, b) => order(b.stage) - order(a.stage) || a.appliedAt.getTime() - b.appliedAt.getTime());

/** Open jobs with the candidates in each stage (closed-out applications left out). */
export function openJobs(jobs: readonly JobFact[], apps: readonly ApplicationFact[]) {
  return jobs
    .filter((j) => j.status === 'OPEN')
    .map((job) => {
      const mine = apps.filter((a) => a.jobId === job.id && !a.exit);
      return {
        job,
        byStage: STAGE_ORDER.map((stage) => ({ stage, count: mine.filter((a) => a.stage === stage).length })),
      };
    });
}

export const openPositions = (jobs: readonly JobFact[]) =>
  jobs.filter((j) => j.status === 'OPEN').reduce((n, j) => n + Math.max(0, j.positions - j.filled), 0);

export const activeCandidates = (apps: readonly ApplicationFact[]) =>
  new Set(apps.filter(isActive).map((a) => a.candidateId)).size;

/* ------------------------------------------------------------------------------------------------ reports */

export interface RecruiterRow {
  recruiter: PersonFact;
  jobs: JobFact[];
  openJobs: number;
  activeCandidates: number;
  applied: number;
  interviewed: number;
  /** Offers sent or answered (drafts left out). */
  offers: number;
  hired: number;
}

export interface HiringReport {
  recruiters: RecruiterRow[];
  totals: { applications: number; reachedInterview: number; rejected: number; openOver30Days: number };
  funnel: { stage: ReportStage; count: number }[];
  sources: { source: string; applied: number; interviewed: number; hired: number }[];
  rejectionReasons: { reason: string; count: number }[];
  timeToHire: { department: string; hires: number; averageDays: number }[];
  ageing: { job: JobFact; daysOpen: number; activeCandidates: number }[];
  workload: { hiringManager: PersonFact; openJobs: number; activeCandidates: number }[];
}

const hired = (a: ApplicationFact) => a.offer?.status === 'ACCEPTED';

/** BR-HIR-046: the Reports page. The recruiter table always covers every recruiter; everything else follows the
    chosen recruiter (their jobs only) when one is given. */
export function hiringReport(
  jobs: readonly JobFact[],
  apps: readonly ApplicationFact[],
  recruiterId: string | null,
  now: Date,
): HiringReport {
  const appsOf = (js: readonly JobFact[]) => {
    const ids = new Set(js.map((j) => j.id));
    return apps.filter((a) => ids.has(a.jobId));
  };

  const people = new Map<string, PersonFact>();
  for (const j of jobs) if (j.recruiter) people.set(j.recruiter.id, j.recruiter);
  const recruiters: RecruiterRow[] = [...people.values()]
    .sort((a, b) => a.fullName.localeCompare(b.fullName))
    .map((recruiter) => {
      const mine = jobs.filter((j) => j.recruiter?.id === recruiter.id);
      const as = appsOf(mine);
      return {
        recruiter,
        jobs: mine,
        openJobs: mine.filter((j) => j.status === 'OPEN').length,
        activeCandidates: as.filter(isActive).length,
        applied: as.length,
        interviewed: as.filter(interviewed).length,
        offers: as.filter((a) => a.offer && a.offer.status !== 'DRAFT').length,
        hired: as.filter(hired).length,
      };
    });

  const js = recruiterId ? jobs.filter((j) => j.recruiter?.id === recruiterId) : [...jobs];
  const as = appsOf(js);
  const jobOf = new Map(js.map((j) => [j.id, j]));

  const reasons = new Map<string, number>();
  for (const a of as.filter((x) => x.exit === 'REJECTED')) {
    const r = a.exitReason ?? 'Other';
    reasons.set(r, (reasons.get(r) ?? 0) + 1);
  }

  const byDept = new Map<string, number[]>();
  for (const a of as) {
    const job = jobOf.get(a.jobId)!;
    const d = daysToHire(a, job.timezone);
    if (d !== null) byDept.set(job.department, [...(byDept.get(job.department) ?? []), d]);
  }

  const ageing = js
    .filter((j) => j.status === 'OPEN' || j.status === 'ON_HOLD')
    .map((job) => ({
      job,
      daysOpen: daysBetween(dayIn(job.createdAt, job.timezone), todayIn(job.timezone, now)),
      activeCandidates: as.filter((a) => a.jobId === job.id && isActive(a)).length,
    }))
    .sort((a, b) => b.daysOpen - a.daysOpen);

  const managers = new Map<string, { hiringManager: PersonFact; openJobs: number; activeCandidates: number }>();
  for (const job of js.filter((j) => j.status === 'OPEN')) {
    const w = managers.get(job.hiringManager.id) ?? {
      hiringManager: job.hiringManager,
      openJobs: 0,
      activeCandidates: 0,
    };
    w.openJobs += 1;
    w.activeCandidates += as.filter((a) => a.jobId === job.id && isActive(a)).length;
    managers.set(job.hiringManager.id, w);
  }

  return {
    recruiters,
    totals: {
      applications: as.length,
      reachedInterview: as.filter((a) => reached(a, 'TECHNICAL_INTERVIEW')).length,
      rejected: as.filter((a) => a.exit === 'REJECTED').length,
      openOver30Days: ageing.filter((a) => a.daysOpen > 30).length,
    },
    funnel: funnel(as),
    sources: CANDIDATE_SOURCES.map((source) => {
      const from = as.filter((a) => a.source === source);
      return {
        source,
        applied: from.length,
        interviewed: from.filter(interviewed).length,
        hired: from.filter(hired).length,
      };
    }).filter((r) => r.applied > 0),
    rejectionReasons: [...reasons.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
    timeToHire: [...byDept.entries()]
      .map(([department, days]) => ({ department, hires: days.length, averageDays: average(days)! }))
      .sort((a, b) => a.department.localeCompare(b.department)),
    ageing,
    workload: [...managers.values()].sort((a, b) => b.activeCandidates - a.activeCandidates),
  };
}

/** BR-HIR-046: the CSV rows, as the frontend's export: Section, Item, Count, Detail. */
export function reportCsvRows(r: HiringReport): (string | number)[][] {
  const top = Math.max(1, r.funnel[0]?.count ?? 0);
  return [
    ...r.funnel.map((f) => ['Funnel', f.stage, f.count, `${Math.round((f.count / top) * 100)}% of applied`]),
    ...r.sources.map((s) => ['Source', s.source, s.applied, `${s.interviewed} interviewed, ${s.hired} hired`]),
    ...r.rejectionReasons.map((x) => ['Rejection reason', x.reason, x.count, '']),
    ...r.timeToHire.map((t) => ['Time to hire', t.department, t.hires, `${t.averageDays} days on average`]),
    ...r.ageing.map((a) => [
      'Open position ageing',
      `${a.job.code} ${a.job.title}`,
      a.daysOpen,
      `${a.activeCandidates} active candidates`,
    ]),
    ...r.workload.map((w) => [
      'Hiring manager workload',
      w.hiringManager.fullName,
      w.openJobs,
      `${w.activeCandidates} active candidates`,
    ]),
    ...r.recruiters.map((x) => [
      'Recruiter',
      x.recruiter.fullName,
      x.jobs.length,
      `${x.openJobs} open, ${x.activeCandidates} active candidates, ${x.interviewed} interviewed, ${x.offers} offers, ` +
        `${x.hired} hired: ${x.jobs.map((j) => j.code).join(' ')}`,
    ]),
  ];
}
