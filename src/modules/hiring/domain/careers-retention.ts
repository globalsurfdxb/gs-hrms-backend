/* Job distribution B2c (JOB_DISTRIBUTION_PLAN.md D9, BR-HIR-071): how long an application from the careers page is
   kept in HR's inbox. Pure — no Nest, no Prisma. Unit-tested in careers-retention.spec.ts.

   - Discarded: deleted 30 days after HR discarded it.
   - Accepted: deleted 30 days after HR accepted it. Everything it carried was copied to the candidate (details, source,
     consent time, a copy of the CV, the message as a note), which follows BR-HIR-055 from then on.
   - Left in NEW: deleted 6 months after the job closed — the job is CLOSED or FILLED and nothing happened on it
     (no history entry, no change) for 6 months, so a job reopened since restarts the clock.
   - Left in NEW with a CV the scanner found infected: deleted 30 days after it came in. HR cannot accept it and the
     file's bytes are already gone.
   Every deletion takes the application's CV with it, in the same transaction. Legal to confirm the periods with the
   privacy notice and consent text. */

export const DECIDED_KEEP_DAYS = 30;
export const NEW_AFTER_CLOSE_MONTHS = 6;
export const INFECTED_KEEP_DAYS = 30;

/** Job statuses after which nobody can be added to the job any more. */
export const CLOSED_JOB_STATUSES = ['CLOSED', 'FILLED'] as const;

const DAY_MS = 86_400_000;

export interface CareersRetentionCutoffs {
  /** Accepted or discarded before this instant → deleted. */
  decided: Date;
  /** NEW on a closed job with no activity since this instant → deleted. */
  closedJob: Date;
  /** NEW with an infected CV, received before this instant → deleted. */
  infected: Date;
}

export function careersRetentionCutoffs(now: Date): CareersRetentionCutoffs {
  const closedJob = new Date(now.getTime());
  closedJob.setUTCMonth(closedJob.getUTCMonth() - NEW_AFTER_CLOSE_MONTHS);
  return {
    decided: new Date(now.getTime() - DECIDED_KEEP_DAYS * DAY_MS),
    closedJob,
    infected: new Date(now.getTime() - INFECTED_KEEP_DAYS * DAY_MS),
  };
}

export type CareersRetentionReason = 'decided' | 'job_closed' | 'cv_infected';

export interface CareersRetentionState {
  status: string;
  decidedAt: Date | null;
  createdAt: Date;
  cvScan: string;
  job: { status: string; lastActivity: Date };
}

/** Why an application is due for deletion, or null when it is kept. The repository's query selects the same rows;
    this decides on the locked row. */
export function careersRetentionReason(
  a: CareersRetentionState,
  c: CareersRetentionCutoffs,
): CareersRetentionReason | null {
  if (a.status !== 'NEW') return a.decidedAt && a.decidedAt < c.decided ? 'decided' : null;
  if ((CLOSED_JOB_STATUSES as readonly string[]).includes(a.job.status) && a.job.lastActivity < c.closedJob) {
    return 'job_closed';
  }
  if (a.cvScan === 'INFECTED' && a.createdAt < c.infected) return 'cv_infected';
  return null;
}
