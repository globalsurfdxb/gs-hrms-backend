/* Q20 / D9 (decided 2026-12-10): a candidate's pre-offer document files are deleted 90 days after their application
   ended (rejected or withdrawn) without a hire. The request, its items and their statuses are kept. Pure. */

export const PREOFFER_FILES_RETENTION_DAYS = 90;

const DAY_MS = 86_400_000;

/** Applications that ended before this instant are due. */
export const filesPurgeCutoff = (now: Date): Date => new Date(now.getTime() - PREOFFER_FILES_RETENTION_DAYS * DAY_MS);
