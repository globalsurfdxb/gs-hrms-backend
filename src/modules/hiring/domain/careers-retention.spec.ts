import { careersRetentionCutoffs, careersRetentionReason, type CareersRetentionState } from './careers-retention.js';

const NOW = new Date('2026-12-14T03:55:00Z');
const c = careersRetentionCutoffs(NOW);
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

const row = (patch: Partial<CareersRetentionState> = {}): CareersRetentionState => ({
  status: 'NEW',
  decidedAt: null,
  createdAt: daysAgo(10),
  cvScan: 'CLEAN',
  job: { status: 'OPEN', lastActivity: daysAgo(1) },
  ...patch,
});

describe('BR-HIR-071 careers application retention', () => {
  it('cutoffs: 30 days for decided and infected, 6 calendar months after the job closed', () => {
    expect(c.decided).toEqual(daysAgo(30));
    expect(c.infected).toEqual(daysAgo(30));
    expect(c.closedJob).toEqual(new Date('2026-06-14T03:55:00Z'));
  });

  it('deletes discarded and accepted ones 30 days after the decision', () => {
    for (const status of ['DISCARDED', 'ACCEPTED']) {
      expect(careersRetentionReason(row({ status, decidedAt: daysAgo(31) }), c)).toBe('decided');
      expect(careersRetentionReason(row({ status, decidedAt: daysAgo(29) }), c)).toBeNull();
    }
  });

  it('deletes NEW ones 6 months after the job closed or filled, with no activity since', () => {
    const old = new Date('2026-06-01T00:00:00Z');
    expect(careersRetentionReason(row({ job: { status: 'CLOSED', lastActivity: old } }), c)).toBe('job_closed');
    expect(careersRetentionReason(row({ job: { status: 'FILLED', lastActivity: old } }), c)).toBe('job_closed');
    expect(careersRetentionReason(row({ job: { status: 'CLOSED', lastActivity: daysAgo(100) } }), c)).toBeNull();
    // Open, on hold or draft — however long ago anything happened.
    for (const status of ['OPEN', 'ON_HOLD', 'DRAFT']) {
      expect(careersRetentionReason(row({ job: { status, lastActivity: old } }), c)).toBeNull();
    }
  });

  it('deletes NEW ones with an infected CV 30 days after they came in', () => {
    expect(careersRetentionReason(row({ cvScan: 'INFECTED', createdAt: daysAgo(31) }), c)).toBe('cv_infected');
    expect(careersRetentionReason(row({ cvScan: 'INFECTED', createdAt: daysAgo(5) }), c)).toBeNull();
    expect(careersRetentionReason(row({ cvScan: 'CLEAN', createdAt: daysAgo(300) }), c)).toBeNull();
  });

  it('a decided one is never kept or deleted for its job or CV', () => {
    const closed = { status: 'CLOSED', lastActivity: new Date('2026-01-01T00:00:00Z') };
    expect(careersRetentionReason(row({ status: 'ACCEPTED', decidedAt: daysAgo(2), job: closed }), c)).toBeNull();
  });
});
