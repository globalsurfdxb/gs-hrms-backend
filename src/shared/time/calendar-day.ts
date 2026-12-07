/* Calendar days ("YYYY-MM-DD") in a location's own timezone. A day in Dubai and a day in Kochi start at different
   instants, so "today" always depends on the location (Location.timezone, an IANA zone). */

/** Today's date in an IANA timezone, e.g. todayIn('Asia/Dubai') → "2026-10-22". */
export function todayIn(timezone: string, now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** A Postgres DATE (read by Prisma as midnight UTC) back to "YYYY-MM-DD". */
export const dayOf = (d: Date): string => d.toISOString().slice(0, 10);

/** "YYYY-MM-DD" to the Date Prisma writes to a DATE column. */
export const dateOfDay = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

/** A real calendar day as "YYYY-MM-DD": the pattern alone lets "2026-02-31" through (stored as 3 March) and
    "2026-13-01" (an invalid Date). */
export const isCalendarDay = (day: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const d = dateOfDay(day);
  return !Number.isNaN(d.getTime()) && dayOf(d) === day;
};

/** Midnight UTC at the start of tomorrow (UTC). A DATE column `< nextUtcDay(now)` keeps every day that may already be
    over somewhere: no timezone is more than a day ahead of UTC, so "today" anywhere is at most tomorrow in UTC. Callers
    then apply each location's own `todayIn`. */
export const nextUtcDay = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
