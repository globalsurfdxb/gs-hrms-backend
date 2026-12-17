import { randomInt, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createTestApp } from '../app.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* Interviews (hiring step 4, BR-HIR-010) and the My Space pages /me/interviews and /me/referrals. Jobs come from the
   fixture: Dubai, hiring manager GS-058 (Team Lead), recruited by the Talent Acquisition Manager. Interviews land on
   a random day well ahead, so runs on the shared e2e database do not clash with each other. */
describe('Interviews API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const day = new Date(Date.now() + randomInt(200, 2000) * 86_400_000).toISOString().slice(0, 10);

  async function onNewJob(patch: Record<string, unknown> = {}) {
    const job = await w.job();
    const c = (await w.send('hr', 'post', '/candidates', w.candidate({ jobId: job.id, ...patch })).expect(201)).body;
    return { job, candidate: c, appId: c.applications[0].id as string };
  }
  const body = (appId: string, patch: Record<string, unknown> = {}) => ({
    applicationId: appId,
    round: 'TECHNICAL',
    date: day,
    time: '10:00',
    durationMin: 60,
    mode: 'TEAMS',
    panelIds: [w.id.teamLead],
    link: 'https://teams.microsoft.com/l/meetup-join/test',
    notes: 'Focus on firewall design.',
    ...patch,
  });
  const get = (who: Who, path: string) => w.as[who].get(`/api/hiring${path}`);
  const schedule = (who: Who, b: object) => w.send(who, 'post', '/interviews', b);

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });
  afterAll(() => app.close());

  it('schedules in the location’s local time, moves the candidate forward and audits without notes', async () => {
    const { appId, candidate } = await onNewJob();
    const res = await schedule('hr', body(appId)).expect(201);
    expect(res.body).toMatchObject({
      round: 'TECHNICAL',
      date: day,
      time: '10:00',
      timezone: 'Asia/Dubai',
      startsAt: `${day}T06:00:00.000Z`,
      endsAt: `${day}T07:00:00.000Z`,
      status: 'SCHEDULED',
      rescheduleCount: 0,
      candidate: { id: candidate.id, name: candidate.name },
      location: { id: 'Dubai' },
      panel: [{ id: w.id.teamLead }],
      application: { id: appId, stage: 'TECHNICAL_INTERVIEW' },
      viewer: { canEdit: true },
    });

    const a = (await get('hr', `/applications/${appId}`).expect(200)).body;
    expect(a.history.at(-1)).toMatchObject({
      from: 'APPLIED',
      to: 'TECHNICAL_INTERVIEW',
      note: 'Interview scheduled: Technical interview',
    });

    // A screening call afterwards does not move the candidate back.
    const call = await schedule('hr', body(appId, { round: 'SCREENING_CALL', time: '15:00' })).expect(201);
    expect(call.body.application.stage).toBe('TECHNICAL_INTERVIEW');

    const audit = (await w.as.superAdmin.get(`/api/admin/audit?action=interview.scheduled&entityId=${res.body.id}`))
      .body.items[0];
    expect(audit).toMatchObject({ module: 'Hiring', after: { round: 'TECHNICAL', durationMin: 60, hasLink: true } });
    expect(JSON.stringify(audit)).not.toContain('firewall');
    expect(JSON.stringify(audit)).not.toContain('teams.microsoft.com');
  });

  it('validates time, duration, panel and link', async () => {
    const { appId } = await onNewJob();
    const code = async (patch: Record<string, unknown>) =>
      (await schedule('hr', body(appId, patch)).expect(400)).body.code;
    expect(await code({ date: '2020-01-01' })).toBe('interview.in_past');
    expect(await code({ date: '2027-02-30' })).toBe('request.invalid'); // not a real day: refused by the DTO
    expect(await code({ link: 'http://teams.example.com/x' })).toBe('interview.invalid_link');
    expect(await code({ panelIds: [w.id.teamLead, '01999999-0000-7000-8000-000000000000'] })).toBe(
      'interview.invalid_panel',
    );
    expect(await code({ panelIds: [] })).toBe('request.invalid');
    expect(await code({ durationMin: 50 })).toBe('request.invalid');
    expect(await code({ time: '9:00' })).toBe('request.invalid');
    expect(await code({ round: 'CULTURE' })).toBe('request.invalid');
  });

  it('warns about overlapping panel bookings (not only identical start times), names only', async () => {
    const { appId } = await onNewJob();
    const first = (await schedule('hr', body(appId, { time: '12:00', panelIds: [w.id.hr, w.id.teamLead] })).expect(201))
      .body;
    const q = (time: string, extra = '') =>
      get(
        'hr',
        `/interviews/clashes?applicationId=${appId}&date=${day}&time=${time}&durationMin=60` +
          `&panelIds=${w.id.hr},${w.id.superAdmin}${extra}`,
      ).expect(200);
    expect((await q('12:30')).body.clashes).toEqual([expect.objectContaining({ id: w.id.hr })]);
    expect((await q('13:00')).body.clashes).toEqual([]);
    expect((await q('11:00')).body.clashes).toEqual([]);
    expect((await q('12:30', `&excludeId=${first.id}`)).body.clashes).toEqual([]);
    expect(JSON.stringify((await q('12:30')).body)).not.toContain(appId);
    // Only a warning: the overlapping interview can still be booked.
    await schedule('hr', body(appId, { round: 'HR', time: '12:30', panelIds: [w.id.hr] })).expect(201);
  });

  it('reschedules, completes and cancels only a scheduled interview', async () => {
    const { appId } = await onNewJob();
    const i = (await schedule('hr', body(appId, { time: '09:00' })).expect(201)).body;

    const moved = await w
      .send('hr', 'put', `/interviews/${i.id}`, {
        date: day,
        time: '16:30',
        durationMin: 45,
        mode: 'IN_PERSON',
        link: '',
      })
      .expect(200);
    expect(moved.body).toMatchObject({
      time: '16:30',
      durationMin: 45,
      mode: 'IN_PERSON',
      link: '',
      rescheduleCount: 1,
    });
    // The same details again change nothing.
    const same = await w.send('hr', 'put', `/interviews/${i.id}`, { date: day, time: '16:30' }).expect(200);
    expect(same.body.rescheduleCount).toBe(1);

    // D10: not before it starts; moved into the past to complete it.
    expect((await w.send('hr', 'post', `/interviews/${i.id}/complete`).expect(409)).body.code).toBe(
      'interview.not_started',
    );
    await w.prisma.interview.update({
      where: { id: i.id },
      // It was moved to 45 minutes above.
      // One clock read: the database requires ends_at = starts_at + duration exactly.
      data: ((at) => ({ startsAt: new Date(at), endsAt: new Date(at + 45 * 60_000) }))(Date.now() - 7_200_000),
    });
    const done = await w.send('hr', 'post', `/interviews/${i.id}/complete`).expect(200);
    expect(done.body).toMatchObject({ status: 'COMPLETED', viewer: { canEdit: false } });
    for (const action of ['complete', 'cancel']) {
      expect((await w.send('hr', 'post', `/interviews/${i.id}/${action}`).expect(409)).body.code).toBe(
        'interview.not_scheduled',
      );
    }
    expect((await w.send('hr', 'put', `/interviews/${i.id}`, { date: day, time: '17:00' }).expect(409)).body.code).toBe(
      'interview.not_scheduled',
    );

    const other = (await schedule('hr', body(appId, { round: 'HR', time: '11:00' })).expect(201)).body;
    expect((await w.send('hr', 'post', `/interviews/${other.id}/cancel`).expect(200)).body.status).toBe('CANCELLED');

    const past = (await get('hr', `/interviews?when=past&applicationId=${appId}`).expect(200)).body;
    expect(past.items.map((x: { id: string }) => x.id).sort()).toEqual([i.id, other.id].sort());
    const upcoming = (await get('hr', `/interviews?applicationId=${appId}`).expect(200)).body;
    expect(upcoming.total).toBe(0);
  });

  it('counts today, this week, upcoming and completed for the Interviews page', async () => {
    const counts = async () => (await get('hr', '/interviews/summary?locationId=Dubai').expect(200)).body;
    // Dubai is UTC+4 all year.
    const dubaiDay = (at: number) => new Date(at + 4 * 3_600_000).toISOString().slice(0, 10);
    const before = await counts();
    const kochi = (await get('hr', '/interviews/summary?locationId=Kochi').expect(200)).body;

    const { appId } = await onNewJob();
    const soon = (await schedule('hr', body(appId, { date: dubaiDay(Date.now() + 86_400_000) })).expect(201)).body;
    const far = (await schedule('hr', body(appId, { round: 'HR', time: '13:00' })).expect(201)).body;
    expect(await counts()).toEqual({
      today: before.today,
      thisWeek: before.thisWeek + 1,
      upcoming: before.upcoming + 2,
      awaitingOutcome: before.awaitingOutcome,
      completed: before.completed,
    });

    // Moved to a minute from now: today by Dubai's calendar (unless that minute is already tomorrow there).
    const startsAt = new Date(Date.now() + 60_000);
    await w.prisma.interview.update({
      where: { id: soon.id },
      data: { startsAt, endsAt: new Date(startsAt.getTime() + 60 * 60_000) },
    });
    const today = dubaiDay(startsAt.getTime()) === dubaiDay(Date.now()) ? 1 : 0;
    expect((await counts()).today).toBe(before.today + today);

    // D10: completed only once started — moved into the past first.
    await w.prisma.interview.update({
      where: { id: far.id },
      // One clock read: the database requires ends_at = starts_at + duration exactly (60 minutes here).
      data: ((at) => ({ startsAt: new Date(at), endsAt: new Date(at + 60 * 60_000) }))(Date.now() - 7_200_000),
    });
    // Over but still scheduled: waiting for an outcome, no longer upcoming, and listed under "awaiting" and "past".
    const waiting = await counts();
    expect(waiting).toMatchObject({ upcoming: before.upcoming + 1, awaitingOutcome: before.awaitingOutcome + 1 });
    const ids = async (when: string) =>
      (await get('hr', `/interviews?when=${when}&applicationId=${appId}`).expect(200)).body.items.map(
        (x: { id: string }) => x.id,
      );
    expect(await ids('awaiting')).toEqual([far.id]);
    expect(await ids('past')).toEqual([far.id]);
    await w.send('hr', 'post', `/interviews/${far.id}/complete`).expect(200);
    expect(await ids('awaiting')).toEqual([]);
    // Cancelled: no longer counted, and nothing left that ends during a later run.
    await w.send('hr', 'post', `/interviews/${soon.id}/cancel`).expect(200);
    expect(await counts()).toEqual({ ...before, completed: before.completed + 1 });

    // Dubai interviews are not in Kochi's counts.
    expect((await get('hr', '/interviews/summary?locationId=Kochi').expect(200)).body).toEqual(kochi);
    await get('hr', `/interviews/summary?locationId=${'x'.repeat(41)}`).expect(400);
  });

  it('refuses a candidate who left the pipeline', async () => {
    const { appId } = await onNewJob();
    const i = (await schedule('hr', body(appId, { time: '08:00' })).expect(201)).body;
    await w.send('hr', 'post', `/applications/${appId}/exit`, { exit: 'WITHDRAWN', reason: 'Took another offer' });
    expect((await schedule('hr', body(appId)).expect(409)).body.code).toBe('interview.application_inactive');
    expect((await w.send('hr', 'put', `/interviews/${i.id}`, { date: day, time: '08:30' }).expect(409)).body.code).toBe(
      'interview.application_inactive',
    );
    // Cancelling it is still possible.
    await w.send('hr', 'post', `/interviews/${i.id}/cancel`).expect(200);
  });

  it('is limited to Interviews permission holders, and to own jobs without full access (BR-HIR-022)', async () => {
    const recruiterCounts = async () => (await get('recruiter', '/interviews/summary').expect(200)).body;
    const before = await recruiterCounts();
    const { appId } = await onNewJob();
    const i = (await schedule('taManager', body(appId, { time: '14:00' })).expect(201)).body;

    for (const who of ['employee', 'officeAdmin', 'teamLead'] as const) {
      await get(who, '/interviews').expect(403);
      await get(who, '/interviews/summary').expect(403);
      await schedule(who, body(appId)).expect(403);
    }
    // The Recruiter persona is not this job's recruiter: the interview and the application are not theirs.
    await get('recruiter', `/interviews/${i.id}`).expect(404);
    await schedule('recruiter', body(appId)).expect(404);
    await w.send('recruiter', 'post', `/interviews/${i.id}/cancel`).expect(404);
    const listed = (await get('recruiter', '/interviews?when=all&pageSize=100').expect(200)).body;
    expect(listed.items.some((x: { id: string }) => x.id === i.id)).toBe(false);

    // On a job they recruit for, they can.
    const own = await w.job(true, 'recruiter');
    const c = (await w.send('recruiter', 'post', '/candidates', w.candidate({ jobId: own.id })).expect(201)).body;
    await schedule('recruiter', body(c.applications[0].id, { time: '15:00' })).expect(201);
    // Their counts only include the interview on their own job.
    expect((await recruiterCounts()).upcoming).toBe(before.upcoming + 1);
  });

  it('My interviews: what a panelist sees, whatever their role', async () => {
    const { appId, candidate } = await onNewJob();
    const i = (await schedule('hr', body(appId, { time: '17:00', panelIds: [w.id.employee, w.id.hr] })).expect(201))
      .body;

    const mine = (await w.as.employee.get('/api/me/interviews').expect(200)).body;
    const row = mine.upcoming.find((x: { id: string }) => x.id === i.id);
    expect(row).toMatchObject({
      candidateId: candidate.id,
      candidateName: candidate.name,
      round: 'TECHNICAL',
      date: day,
      time: '17:00',
      otherPanel: [{ id: w.id.hr }],
      status: 'SCHEDULED',
    });
    expect(JSON.stringify(row)).not.toContain(candidate.email);

    const notMine = (await w.as.teamLead.get('/api/me/interviews').expect(200)).body;
    expect([...notMine.upcoming, ...notMine.past].some((x: { id: string }) => x.id === i.id)).toBe(false);
  });

  describe('BR-HIR-049 a candidate I interview (read-only)', () => {
    it('shows the profile and only my applications and interviews — no contact details, salary or notes', async () => {
      const { appId, candidate } = await onNewJob({
        currentCity: 'Sharjah',
        cvName: 'priya-cv.pdf',
        currentSalary: '9000',
        expectedSalary: '12000',
      });
      await w.send('hr', 'post', `/candidates/${candidate.id}/notes`, { text: 'Wants 12k, flexible.' }).expect(201);
      const mine = (await schedule('hr', body(appId, { time: '11:00', panelIds: [w.id.employee] })).expect(201)).body;
      // Another round on the same application without me, and the same candidate on a second job without me.
      await schedule('hr', body(appId, { round: 'FINAL', time: '14:00', panelIds: [w.id.hr] })).expect(201);
      const other = await w.job();
      const otherApp = (
        await w.send('hr', 'post', `/candidates/${candidate.id}/applications`, { jobId: other.id }).expect(201)
      ).body;
      await schedule('hr', body(otherApp.id, { time: '16:00', panelIds: [w.id.hr] })).expect(201);

      const res = (await w.as.employee.get(`/api/me/candidates/${candidate.id}`).expect(200)).body;
      expect(res).toEqual({
        id: candidate.id,
        name: candidate.name,
        location: { id: expect.any(String), name: expect.any(String) },
        currentTitle: 'Network Engineer',
        currentCompany: 'Emirates Networks LLC',
        currentCity: 'Sharjah',
        experienceYears: 4.5,
        noticeDays: 30,
        visaStatus: '',
        cvName: 'priya-cv.pdf',
        cv: null,
        links: '',
        tags: [],
        applications: [
          {
            id: appId,
            jobCode: expect.any(String),
            jobTitle: 'Network Engineer',
            stage: 'TECHNICAL_INTERVIEW',
            exit: null,
            appliedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
            interviews: [
              {
                id: mine.id,
                round: 'TECHNICAL',
                date: day,
                time: '11:00',
                timezone: 'Asia/Dubai',
                startsAt: expect.any(String),
                endsAt: expect.any(String),
                durationMin: 60,
                mode: 'TEAMS',
                status: 'SCHEDULED',
              },
            ],
          },
        ],
      });
      const text = JSON.stringify(res);
      // toEqual above already rules out every other field (salary, source, notes, stage history).
      for (const hidden of [candidate.email, candidate.phone, 'Wants 12k']) expect(text).not.toContain(hidden);
    });

    it('closes when the interview is cancelled (BR-HIR-056, Q10)', async () => {
      const { appId, candidate } = await onNewJob();
      const i = (await schedule('hr', body(appId, { time: '12:00', panelIds: [w.id.employee] })).expect(201)).body;
      await w.as.employee.get(`/api/me/candidates/${candidate.id}`).expect(200);
      await w.send('hr', 'post', `/interviews/${i.id}/cancel`).expect(200);
      await w.as.employee.get(`/api/me/candidates/${candidate.id}`).expect(404);
    });

    it('closes as soon as a reschedule takes me off the panel', async () => {
      const { appId, candidate } = await onNewJob();
      const i = (await schedule('hr', body(appId, { time: '08:00', panelIds: [w.id.employee] })).expect(201)).body;
      await w.as.employee.get(`/api/me/candidates/${candidate.id}`).expect(200);

      await w.send('hr', 'put', `/interviews/${i.id}`, { date: day, time: '08:30', panelIds: [w.id.hr] }).expect(200);
      await w.as.employee.get(`/api/me/candidates/${candidate.id}`).expect(404);
      // The new panelist sees it instead.
      await w.as.hr.get(`/api/me/candidates/${candidate.id}`).expect(200);
    });

    it('is 404 for anyone not on a panel of the candidate, even with hiring access', async () => {
      const { appId, candidate } = await onNewJob();
      await schedule('hr', body(appId, { time: '13:00', panelIds: [w.id.employee] })).expect(201);
      // The hiring manager, HR and the recruiter see the candidate on /hiring, but not through the panel view.
      for (const who of ['teamLead', 'hr', 'taManager', 'officeAdmin', 'recruiter'] as const)
        await w.as[who].get(`/api/me/candidates/${candidate.id}`).expect(404);
      // A candidate with no interview at all, and an unknown id.
      const { candidate: none } = await onNewJob();
      await w.as.employee.get(`/api/me/candidates/${none.id}`).expect(404);
      await w.as.employee.get(`/api/me/candidates/${randomUUID()}`).expect(404);
      await w.as.employee.get('/api/me/candidates/not-a-uuid').expect(400);
    });
  });

  it('My referrals: status only, and the open roles that take referrals', async () => {
    const job = await w.job();
    const c = (
      await w
        .send(
          'hr',
          'post',
          '/candidates',
          w.candidate({ jobId: job.id, source: 'EMPLOYEE_REFERRAL', referrerId: w.id.employee }),
        )
        .expect(201)
    ).body;

    const mine = (await w.as.employee.get('/api/me/referrals').expect(200)).body;
    expect(mine.referrals).toContainEqual({
      id: c.applications[0].id,
      candidateName: c.name,
      jobTitle: 'Network Engineer',
      referredOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      status: 'RECEIVED',
    });
    expect(mine.openRoles.some((r: { jobId: string }) => r.jobId === job.id)).toBe(true);

    const someoneElse = (await w.as.teamLead.get('/api/me/referrals').expect(200)).body;
    expect(someoneElse.referrals.some((r: { id: string }) => r.id === c.applications[0].id)).toBe(false);
  });
});
