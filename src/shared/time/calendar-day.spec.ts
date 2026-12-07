import { dateOfDay, dayOf, nextUtcDay, todayIn } from './calendar-day.js';

describe('todayIn', () => {
  // 22 Oct 2026, 20:00 UTC = 23 Oct in Dubai (UTC+4) and Kochi (UTC+5:30), still 22 Oct in UTC.
  const now = new Date('2026-10-22T20:00:00Z');

  it('uses the location timezone, not the server clock', () => {
    expect(todayIn('Asia/Dubai', now)).toBe('2026-10-23');
    expect(todayIn('Asia/Kolkata', now)).toBe('2026-10-23');
    expect(todayIn('UTC', now)).toBe('2026-10-22');
  });
});

describe('dayOf / dateOfDay', () => {
  it('round-trips a calendar day', () => {
    expect(dayOf(dateOfDay('2026-11-01'))).toBe('2026-11-01');
  });
});

describe('nextUtcDay', () => {
  it('is midnight UTC at the start of tomorrow, whatever the time today', () => {
    expect(nextUtcDay(new Date('2026-12-07T00:00:00Z')).toISOString()).toBe('2026-12-08T00:00:00.000Z');
    expect(nextUtcDay(new Date('2026-12-31T23:59:59Z')).toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});
