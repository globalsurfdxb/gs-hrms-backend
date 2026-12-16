import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createTestApp } from '../app.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* Hiring dashboard and reports (step 9a, BR-HIR-044…046, D1–D4). e2e runs share one database, so figures are
   checked as differences before and after this test's own actions, or by finding this test's own records. */
describe('Hiring dashboard and reports API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;

  const get = (who: Who, path: string) => w.as[who].get(`/api/hiring${path}`);
  const post = (who: Who, path: string, body?: object) => w.send(who, 'post', path, body);
  const dashboard = async (who: Who = 'hr') => (await get(who, '/dashboard?locationId=Dubai').expect(200)).body;
  const report = async (q = '') => (await get('taManager', `/reports?locationId=Dubai${q}`).expect(200)).body;
  const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  /** A new candidate on `jobId`; returns the application id. */
  const candidateOn = async (jobId: string, patch: object = {}) =>
    (await post('hr', '/candidates', w.candidate({ jobId, ...patch })).expect(201)).body.applications[0].id as string;

  /** An offer sent for a new candidate on `jobId`, expiring in `days`. */
  async function sentOffer(jobId: string, days: number) {
    const appId = await candidateOn(jobId);
    await post('hr', `/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
    await post('hr', `/applications/${appId}/documents/waive`, { reason: 'Internal move' }).expect(200);
    const offer = (
      await post('hr', `/applications/${appId}/offer`, {
        lines: [{ label: 'Basic', amount: '9137.45' }],
        joiningDate: future(40),
        probationMonths: 6,
        expiryDate: future(days),
      }).expect(201)
    ).body;
    await post('hr', `/offers/${offer.id}/letter`).expect(200);
    await post('hr', `/offers/${offer.id}/send`).expect(200);
    return { appId, offerId: offer.id as string };
  }

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('dashboard (BR-HIR-045, D1)', () => {
    it('shows each section only with its permission; no hiring permission is a 403', async () => {
      expect((await get('employee', '/dashboard').expect(403)).body.code).toBe('hiring.no_access');

      // Team Lead: Requisitions only.
      const lead = await dashboard('teamLead');
      expect(lead.approvals).toEqual(expect.objectContaining({ items: expect.any(Array) }));
      expect(lead).toMatchObject({ jobs: null, pipeline: null, interviews: null, offers: null });

      // Recruiter: Recruiting only.
      const rec = await dashboard('recruiter');
      expect(rec.approvals).toBeNull();
      for (const k of ['jobs', 'pipeline', 'interviews', 'offers']) expect(rec[k]).not.toBeNull();

      const hr = await dashboard('hr');
      for (const k of ['approvals', 'jobs', 'pipeline', 'interviews', 'offers']) expect(hr[k]).not.toBeNull();
      await get('hr', `/dashboard?locationId=${'x'.repeat(41)}`).expect(400);
    });

    it('counts a new job, its candidates and the ones waiting for an interview', async () => {
      const before = await dashboard();
      const job = await w.job(true, 'recruiter');
      const a1 = await candidateOn(job.id);
      await candidateOn(job.id, { source: 'AGENCY', agency: 'Talent Partners' });
      await post('hr', `/applications/${a1}/move`, { stage: 'SCREENING' }).expect(200);

      const after = await dashboard();
      expect(after.jobs.openJobs - before.jobs.openJobs).toBe(1);
      expect(after.jobs.openPositions - before.jobs.openPositions).toBe(2);
      const row = after.jobs.items.find((j: { id: string }) => j.id === job.id);
      expect(row).toMatchObject({ code: job.code, positions: 2, filled: 0 });
      expect(row.byStage.map((s: { count: number }) => s.count)).toEqual([1, 1, 0, 0, 0, 0]);
      expect(after.pipeline.activeCandidates - before.pipeline.activeCandidates).toBe(2);
      expect(after.pipeline.waitingForInterviewTotal - before.pipeline.waitingForInterviewTotal).toBe(1);
      expect(after.pipeline.funnel[1].count - before.pipeline.funnel[1].count).toBe(1);
      expect(after.pipeline.activity[0]).toMatchObject({ applicationId: a1, from: 'APPLIED', to: 'SCREENING' });

      // Booking the interview takes them off the waiting list.
      const startsAt = future(3);
      await post('hr', '/interviews', {
        applicationId: a1,
        round: 'SCREENING_CALL',
        date: startsAt,
        time: '10:00',
        durationMin: 30,
        mode: 'PHONE',
        panelIds: [w.id.teamLead],
      }).expect(201);
      const booked = await dashboard();
      expect(booked.pipeline.waitingForInterviewTotal).toBe(before.pipeline.waitingForInterviewTotal);
      expect(booked.interviews.thisWeek - before.interviews.thisWeek).toBe(1);
    });

    it('a recruiter or hiring manager sees their own jobs only (BR-HIR-022)', async () => {
      const theirs = await w.job(true, 'taManager');
      const app1 = await candidateOn(theirs.id);
      await post('hr', `/applications/${app1}/move`, { stage: 'SCREENING' }).expect(200);
      const rec = await dashboard('recruiter');
      const ids = (xs: { id?: string; applicationId?: string }[]) => xs.map((x) => x.id ?? x.applicationId);
      expect(ids(rec.jobs.items)).not.toContain(theirs.id);
      expect(rec.pipeline.activity.map((a: { applicationId: string }) => a.applicationId)).not.toContain(app1);
      expect((await dashboard('hr')).jobs.items.map((j: { id: string }) => j.id)).toContain(theirs.id);
    });

    it('lists offers about to expire and accepted offers ready for onboarding', async () => {
      const before = await dashboard();
      const job = await w.job(true, 'recruiter');
      const expiring = await sentOffer(job.id, 2);
      const accepted = await sentOffer(job.id, 10);
      await post('hr', `/offers/${accepted.offerId}/response`, { decision: 'ACCEPTED' }).expect(200);

      const after = await dashboard();
      const soon = after.offers.expiring.find((o: { offerId: string }) => o.offerId === expiring.offerId);
      expect(soon).toMatchObject({ applicationId: expiring.appId, date: future(2) });
      expect(soon.daysLeft).toBeGreaterThanOrEqual(1);
      expect(soon.daysLeft).toBeLessThanOrEqual(3);
      expect(after.offers.expiring.map((o: { offerId: string }) => o.offerId)).not.toContain(accepted.offerId);
      expect(after.offers.readyToOnboard.map((o: { offerId: string }) => o.offerId)).toContain(accepted.offerId);
      expect(after.offers.accepted - before.offers.accepted).toBe(1);
      expect(after.offers.answered - before.offers.answered).toBe(1);
      expect(after.offers.pending - before.offers.pending).toBe(1);
      expect(after.offers.acceptanceRate).toEqual(expect.any(Number));
      expect(after.offers.averageDaysToHire).toEqual(expect.any(Number));
      // Never an amount on the dashboard (a dotted amount cannot appear inside an id or a count).
      expect(JSON.stringify(after.offers)).not.toContain('9137.45');
      expect(JSON.stringify(after.offers)).not.toMatch(/"(amount|lines|salary|total)"/i);
    });
  });

  describe('reports (BR-HIR-046, D2)', () => {
    it('are for the reports permission with full hiring access only', async () => {
      await get('recruiter', '/reports').expect(403);
      await get('teamLead', '/reports').expect(403);
      await get('officeAdmin', '/reports').expect(403);
      await get('employee', '/reports').expect(403);
      await get('recruiter', '/reports/export').expect(403);
      await get('hr', '/reports?recruiterId=not-a-uuid').expect(400);
      await get('hr', '/reports').expect(200);
    });

    it('follow the chosen recruiter, and always list every recruiter', async () => {
      const mine = `&recruiterId=${w.id.recruiter}`;
      const before = await report(mine);
      const job = await w.job(true, 'recruiter');
      const a1 = await candidateOn(job.id, { source: 'AGENCY', agency: 'Talent Partners' });
      await candidateOn(job.id);
      await post('hr', `/applications/${a1}/exit`, { exit: 'REJECTED', reason: 'Cultural fit' }).expect(200);
      await candidateOn((await w.job(true, 'taManager')).id);

      const after = await report(mine);
      expect(after.totals.applications - before.totals.applications).toBe(2);
      expect(after.totals.rejected - before.totals.rejected).toBe(1);
      const reason = (r: typeof after) =>
        r.rejectionReasons.find((x: { reason: string }) => x.reason === 'Cultural fit')?.count ?? 0;
      expect(reason(after) - reason(before)).toBe(1);
      const agency = (r: typeof after) =>
        r.sources.find((x: { source: string }) => x.source === 'AGENCY')?.applied ?? 0;
      expect(agency(after) - agency(before)).toBe(1);
      expect(after.ageing.map((a: { job: { id: string } }) => a.job.id)).toContain(job.id);
      expect(after.funnel.map((f: { stage: string }) => f.stage)).toEqual([
        'APPLIED',
        'SCREENING',
        'TECHNICAL_INTERVIEW',
        'HR_INTERVIEW',
        'OFFER',
        'HIRED',
      ]);

      const people = after.recruiters.map((r: { recruiter: { id: string } }) => r.recruiter.id);
      expect(people).toEqual(expect.arrayContaining([w.id.recruiter, w.id.taManager]));
      const row = after.recruiters.find((r: { recruiter: { id: string } }) => r.recruiter.id === w.id.recruiter);
      expect(row.jobs.map((j: { id: string }) => j.id)).toContain(job.id);
    });

    it('export as CSV through the safe CSV writer, audited', async () => {
      const r = await get('taManager', `/reports/export?locationId=Dubai&recruiterId=${w.id.recruiter}`).expect(200);
      expect(r.headers['content-type']).toContain('text/csv');
      expect(r.headers['content-disposition']).toMatch(/hiring-report-Dubai-\d{4}-\d{2}-\d{2}\.csv/);
      expect(r.text.split('\r\n')[0]).toBe('Section,Item,Count,Detail');
      expect(r.text).toContain('Funnel,APPLIED,');
      const audit = (
        await w.as.superAdmin.get('/api/admin/audit?action=hiring.report_exported&module=Hiring').expect(200)
      ).body.items;
      expect(audit[0]).toMatchObject({
        actor: expect.objectContaining({ id: w.id.taManager }),
        after: expect.objectContaining({ locationId: 'Dubai', recruiterId: w.id.recruiter }),
      });
    });
  });
});
