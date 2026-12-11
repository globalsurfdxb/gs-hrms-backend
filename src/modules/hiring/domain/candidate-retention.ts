import { conflict } from '../../../shared/errors/app-error.js';

/* Q10 (decided 2026-12-11): how long a candidate's personal data is kept, and how long a panelist keeps their view.
   Pure — no Nest, no Prisma. Unit-tested in candidate-retention.spec.ts.

   - A candidate's data is removed 12 months after their last activity: when they were added, a note, or a change on
     any of their applications (a later application restarts the clock). Only once every application has ended without
     a hire (rejected or withdrawn); an application in progress or on hold keeps everything.
   - "Removed" = anonymised: the row stays as "Removed candidate", so applications still count on jobs and in reports.
   - HR may remove a candidate's data earlier, on request, under the same conditions (not hired, nothing in progress).
   - A panelist's view of a candidate (BR-HIR-049) ends 30 days after the application ended; cancelled interviews do
     not count. */

export const CANDIDATE_RETENTION_MONTHS = 12;
export const PANEL_ACCESS_DAYS_AFTER_END = 30;

/** How an application leaves the pipeline for good. ON_HOLD is a pause, not an end. */
export const ENDED_EXITS = ['REJECTED', 'WITHDRAWN'] as const;

export const REMOVED_NAME = 'Removed candidate';

/** A unique address that is never a real one (`.invalid`, RFC 2606), so the email stays unique and a new candidate with
    the old address is simply a new candidate. */
export const removedEmail = (candidateId: string): string => `removed-${candidateId}@removed.invalid`;

const DAY_MS = 86_400_000;

/** Candidates with no activity since this instant are due: the same day and time, 12 months earlier. */
export function retentionCutoff(now: Date): Date {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - CANDIDATE_RETENTION_MONTHS);
  return d;
}

/** A panelist keeps the view of an application that ended at or after this instant. */
export const panelAccessCutoff = (now: Date): Date => new Date(now.getTime() - PANEL_ACCESS_DAYS_AFTER_END * DAY_MS);

export interface RemovalState {
  removedAt: Date | null;
  applications: { stage: string; exit: string | null }[];
}

/** HR's "remove data now": never for someone hired, nor while an application is in progress or on hold. */
export function assertCanRemove(c: RemovalState): void {
  if (c.removedAt) throw conflict('candidate.removed', "This candidate's data has already been removed");
  if (c.applications.some((a) => a.stage === 'HIRED' && a.exit === null)) {
    throw conflict('candidate.hired', 'This candidate was hired: their data now belongs to the employee record');
  }
  if (c.applications.some((a) => !(ENDED_EXITS as readonly string[]).includes(a.exit ?? ''))) {
    throw conflict(
      'candidate.in_process',
      'This candidate has an application in progress or on hold: end it first (reject or withdraw)',
    );
  }
}

/** Nothing changes on a removed candidate (edit, tags, notes, CV, a new application). */
export function assertNotRemoved(removedAt: Date | null): void {
  if (removedAt) throw conflict('candidate.removed', "This candidate's data was removed; nothing can be changed");
}
