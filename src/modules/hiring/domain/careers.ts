/* The public careers page (Q29 B1, BR-HIR-067; JOB_DISTRIBUTION_PLAN.md D1–D4). A job is shown while it is OPEN, HR
   left it listed, and its closing date (the last day to apply, in the job's location) has not passed. Everything
   else — a draft, a job on hold, closed or filled, an unlisted one, an unknown code — is the same "not found", so the
   page never tells a confidential job from a missing one. Pure: no Nest, no Prisma. */

/** Job codes are JOB-0001…; anything else is not looked up. */
export const CAREERS_CODE = /^JOB-\d{4,9}$/;

/** At most this many jobs on the list (there are a few dozen open at a time). */
export const CAREERS_LIST_LIMIT = 200;

export interface CareersCandidate {
  status: string;
  listed: boolean;
  /** YYYY-MM-DD, the last day to apply. */
  closingDate: string;
}

/** BR-HIR-067: shown when OPEN, listed and `today` (in the job's location) is on or before the closing date. */
export function onCareersPage(job: CareersCandidate, today: string): boolean {
  return job.status === 'OPEN' && job.listed && job.closingDate >= today;
}
