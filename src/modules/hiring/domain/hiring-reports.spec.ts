import {
  answered,
  daysBetween,
  daysToHire,
  hiringReport,
  interviewed,
  offerFigures,
  openPositions,
  reached,
  reportCsvRows,
  waitingForInterview,
  type ApplicationFact,
  type JobFact,
  type OfferFact,
} from './hiring-reports.js';

const NOW = new Date('2026-12-04T08:00:00Z'); // 12:00 in Dubai
const TZ = 'Asia/Dubai';
const person = (id: string, fullName: string) => ({ id, employeeCode: id, fullName });
const ana = person('r1', 'Ana Recruiter');
const ben = person('r2', 'Ben Recruiter');
const lead = person('m1', 'Lena Lead');

const job = (id: string, patch: Partial<JobFact> = {}): JobFact => ({
  id,
  code: `JOB-${id}`,
  title: 'Network Engineer',
  status: 'OPEN',
  positions: 2,
  filled: 0,
  createdAt: new Date('2026-10-01T06:00:00Z'),
  department: 'Cloud & Infra',
  timezone: TZ,
  recruiter: ana,
  hiringManager: lead,
  ...patch,
});

let n = 0;
const app = (patch: Partial<ApplicationFact> = {}): ApplicationFact => ({
  id: `a${++n}`,
  jobId: 'j1',
  candidateId: `c${n}`,
  candidateName: 'Priya Nair',
  source: 'LINKEDIN',
  stage: 'APPLIED',
  exit: null,
  exitReason: null,
  appliedAt: new Date('2026-11-01T06:00:00Z'),
  reached: ['APPLIED'],
  interviewBooked: false,
  offer: null,
  ...patch,
});

const offer = (patch: Partial<OfferFact> = {}): OfferFact => ({
  id: 'o1',
  code: 'OFF-0001',
  status: 'SENT',
  expiryDate: new Date('2026-12-06T00:00:00Z'),
  joiningDate: new Date('2027-01-10T00:00:00Z'),
  respondedAt: null,
  employeeId: null,
  ...patch,
});

describe('BR-HIR-044 report definitions', () => {
  it('a stage is reached when history entered it or the candidate is at or beyond it', () => {
    expect(reached(app({ stage: 'HR_INTERVIEW' }), 'SCREENING')).toBe(true);
    expect(
      reached(app({ stage: 'SCREENING', reached: ['APPLIED', 'TECHNICAL_INTERVIEW'] }), 'TECHNICAL_INTERVIEW'),
    ).toBe(true);
    expect(reached(app({ stage: 'SCREENING', exit: 'REJECTED' }), 'TECHNICAL_INTERVIEW')).toBe(false);
  });

  it('interviewed = reached the technical or the HR interview', () => {
    expect(interviewed(app({ stage: 'SCREENING', reached: ['APPLIED', 'HR_INTERVIEW'] }))).toBe(true);
    expect(interviewed(app({ stage: 'OFFER' }))).toBe(true);
    expect(interviewed(app({ stage: 'SCREENING' }))).toBe(false);
  });

  it('an offer is answered when accepted, declined or sent and past its expiry', () => {
    expect(answered(offer({ status: 'SENT', expiryDate: new Date('2026-12-03T00:00:00Z') }), '2026-12-04')).toBe(true);
    expect(answered(offer({ status: 'SENT', expiryDate: new Date('2026-12-04T00:00:00Z') }), '2026-12-04')).toBe(false);
    expect(answered(offer({ status: 'DECLINED' }), '2026-12-04')).toBe(true);
    expect(answered(offer({ status: 'DRAFT' }), '2026-12-04')).toBe(false);
  });

  it('time to hire counts calendar days in the location timezone, applying to accepting', () => {
    // Applied 1 Nov 23:30 Dubai (19:30 UTC), accepted 3 Nov 00:30 Dubai (2 Nov 20:30 UTC): 2 days, not 1.
    const a = app({
      appliedAt: new Date('2026-11-01T19:30:00Z'),
      offer: offer({ status: 'ACCEPTED', respondedAt: new Date('2026-11-02T20:30:00Z') }),
    });
    expect(daysToHire(a, TZ)).toBe(2);
    expect(daysToHire(app({ offer: offer() }), TZ)).toBeNull();
    expect(daysBetween('2026-11-30', '2026-12-02')).toBe(2);
  });
});

describe('BR-HIR-045 dashboard figures', () => {
  it('counts pending, answered and accepted offers, the acceptance rate and the average time to hire', () => {
    const apps = [
      app({ offer: offer({ status: 'DRAFT' }) }),
      app({ offer: offer({ status: 'SENT' }) }),
      app({ offer: offer({ status: 'SENT', expiryDate: new Date('2026-12-01T00:00:00Z') }) }),
      app({ offer: offer({ status: 'DECLINED' }) }),
      app({
        appliedAt: new Date('2026-11-01T06:00:00Z'),
        offer: offer({ status: 'ACCEPTED', respondedAt: new Date('2026-11-11T06:00:00Z') }),
      }),
      app({
        appliedAt: new Date('2026-11-01T06:00:00Z'),
        offer: offer({ status: 'ACCEPTED', respondedAt: new Date('2026-11-21T06:00:00Z'), employeeId: 'e1' }),
      }),
    ];
    const f = offerFigures([job('j1')], apps, NOW);
    expect(f).toMatchObject({ pending: 3, answered: 4, accepted: 2, acceptanceRate: 50, averageDaysToHire: 15 });
    expect(f.readyToOnboard).toHaveLength(1);
    expect(offerFigures([job('j1')], [app()], NOW)).toMatchObject({ acceptanceRate: null, averageDaysToHire: null });
  });

  it('expiring = sent with 3 days or less left, from yesterday on, soonest first', () => {
    const at = (day: string) => app({ offer: offer({ expiryDate: new Date(`${day}T00:00:00Z`) }) });
    const f = offerFigures([job('j1')], [at('2026-12-08'), at('2026-12-07'), at('2026-12-03'), at('2026-12-02')], NOW);
    expect(f.expiring.map((e) => e.daysLeft)).toEqual([-1, 3]);
  });

  it('waiting for an interview: past screening, still in, nothing booked, furthest along first', () => {
    const list = waitingForInterview([
      app({ stage: 'SCREENING' }),
      app({ stage: 'HR_INTERVIEW' }),
      app({ stage: 'TECHNICAL_INTERVIEW', interviewBooked: true }),
      app({ stage: 'SCREENING', exit: 'ON_HOLD' }),
      app({ stage: 'APPLIED' }),
    ]);
    expect(list.map((a) => a.stage)).toEqual(['HR_INTERVIEW', 'SCREENING']);
  });

  it('open positions = unfilled places on open jobs', () => {
    expect(openPositions([job('j1', { positions: 3, filled: 1 }), job('j2', { status: 'ON_HOLD' })])).toBe(2);
  });
});

describe('BR-HIR-046 hiring report', () => {
  const jobs = [
    job('j1'),
    job('j2', { recruiter: ben, status: 'ON_HOLD', createdAt: new Date('2026-11-20T06:00:00Z') }),
    job('j3', { recruiter: null }),
  ];
  const apps = [
    app({ jobId: 'j1', stage: 'OFFER', source: 'LINKEDIN', offer: offer({ status: 'DRAFT' }) }),
    app({
      jobId: 'j1',
      stage: 'HIRED',
      source: 'AGENCY',
      offer: offer({ status: 'ACCEPTED', respondedAt: new Date('2026-11-11T06:00:00Z') }),
    }),
    app({ jobId: 'j1', stage: 'SCREENING', exit: 'REJECTED', exitReason: 'Skills mismatch' }),
    app({ jobId: 'j2', stage: 'TECHNICAL_INTERVIEW', exit: 'REJECTED', exitReason: 'Cultural fit' }),
    app({ jobId: 'j2', stage: 'APPLIED', exit: 'REJECTED', exitReason: 'Skills mismatch' }),
    app({ jobId: 'j3', stage: 'APPLIED' }),
  ];

  it('the recruiter table covers every recruiter, whatever the filter', () => {
    const r = hiringReport(jobs, apps, 'r2', NOW);
    expect(r.recruiters.map((x) => x.recruiter.fullName)).toEqual(['Ana Recruiter', 'Ben Recruiter']);
    expect(r.recruiters[0]).toMatchObject({
      openJobs: 1,
      applied: 3,
      activeCandidates: 1,
      interviewed: 2,
      offers: 1,
      hired: 1,
    });
  });

  it('everything else follows the chosen recruiter', () => {
    const all = hiringReport(jobs, apps, null, NOW);
    expect(all.totals).toEqual({ applications: 6, reachedInterview: 3, rejected: 3, openOver30Days: 2 });
    expect(all.rejectionReasons).toEqual([
      { reason: 'Skills mismatch', count: 2 },
      { reason: 'Cultural fit', count: 1 },
    ]);
    expect(all.sources).toEqual([
      { source: 'LINKEDIN', applied: 5, interviewed: 2, hired: 0 },
      { source: 'AGENCY', applied: 1, interviewed: 1, hired: 1 },
    ]);
    expect(all.timeToHire).toEqual([{ department: 'Cloud & Infra', hires: 1, averageDays: 10 }]);
    expect(all.ageing.map((a) => [a.job.id, a.daysOpen])).toEqual([
      ['j1', 64],
      ['j3', 64],
      ['j2', 14],
    ]);
    expect(all.workload).toEqual([{ hiringManager: lead, openJobs: 2, activeCandidates: 2 }]);

    const ben = hiringReport(jobs, apps, 'r2', NOW);
    expect(ben.totals).toEqual({ applications: 2, reachedInterview: 1, rejected: 2, openOver30Days: 0 });
    expect(ben.funnel.map((f) => f.count)).toEqual([2, 1, 1, 0, 0, 0]);
  });

  it('exports the same sections as the frontend CSV', () => {
    const rows = reportCsvRows(hiringReport(jobs, apps, null, NOW));
    expect(rows[0]).toEqual(['Funnel', 'APPLIED', 6, '100% of applied']);
    expect(new Set(rows.map((r) => r[0]))).toEqual(
      new Set([
        'Funnel',
        'Source',
        'Rejection reason',
        'Time to hire',
        'Open position ageing',
        'Hiring manager workload',
        'Recruiter',
      ]),
    );
  });
});
