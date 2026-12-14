import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createTestApp } from '../app.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* Job distribution B3 (BR-HIR-070, D10–D12 decided 2026-12-14): where a job is posted on the boards. Seen with Jobs →
   View on the caller's jobs; recorded, corrected and removed with Jobs → Edit and full hiring access. A LIVE posting on
   a job that is not open is a take-down reminder; a posting taken down is offered for reposting when the job opens
   again. Never deleted. */
describe('Job board postings', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let job: { id: string; code: string };
  const today = new Date().toISOString().slice(0, 10);
  const NAUKRI = { board: 'NAUKRI', url: 'https://www.naukri.com/job-listings-network-engineer-1', postedOn: today };

  const postings = (who: Who, jobId = job.id) => w.as[who].get(`/api/hiring/jobs/${jobId}/postings`);
  const record = (who: Who, body: object, jobId = job.id) => w.send(who, 'post', `/jobs/${jobId}/postings`, body);
  const remove = (
    who: Who,
    p: { id: string; updatedAt: string },
    body: object = { reason: 'TAKEN_DOWN' },
    jobId = job.id,
  ) => w.send(who, 'post', `/jobs/${jobId}/postings/${p.id}/remove`, { updatedAt: p.updatedAt, ...body });
  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items as {
      after?: Record<string, unknown>;
    }[];

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
    job = await w.job(true, 'recruiter');
  });
  afterAll(async () => {
    await app.close();
  });

  it('HR records a posting: History entry and audit row', async () => {
    const res = await record('hr', NAUKRI).expect(201);
    expect(res.body).toMatchObject({
      board: 'NAUKRI',
      boardName: '',
      label: 'Naukri',
      url: NAUKRI.url,
      postedOn: today,
      status: 'LIVE',
      takeDown: false,
      repost: false,
      createdBy: { id: w.id.hr },
      removedBy: null,
    });
    const detail = (await w.as.hr.get(`/api/hiring/jobs/${job.id}`).expect(200)).body as {
      history?: { text: string }[];
      events?: { text: string }[];
    };
    expect(JSON.stringify(detail)).toContain('Posted on Naukri');
    const [a] = await audit('job_posting.recorded', res.body.id);
    expect(a?.after).toMatchObject({ jobId: job.id, board: 'NAUKRI' });
  });

  it('checks the board name, link and date', async () => {
    expect((await record('hr', { ...NAUKRI, board: 'OTHER' }).expect(400)).body.code).toBe('job_posting.board_name');
    const other = await record('hr', { ...NAUKRI, board: 'OTHER', boardName: ' GulfTalent ' }).expect(201);
    expect(other.body).toMatchObject({ boardName: 'GulfTalent', label: 'GulfTalent' });
    await record('hr', { ...NAUKRI, url: 'javascript:alert(1)' }).expect(400);
    await record('hr', { ...NAUKRI, url: 'naukri.com/x' }).expect(400);
    expect((await record('hr', { ...NAUKRI, postedOn: '2999-01-01' }).expect(400)).body.code).toBe(
      'job_posting.posted_in_future',
    );
  });

  it('corrects a live posting; never once removed', async () => {
    const p = (
      await record('hr', { ...NAUKRI, board: 'LINKEDIN', url: 'https://www.linkedin.com/jobs/view/1' }).expect(201)
    ).body;
    const fixed = await w
      .send('hr', 'patch', `/jobs/${job.id}/postings/${p.id}`, {
        url: 'https://www.linkedin.com/jobs/view/2',
        updatedAt: p.updatedAt,
      })
      .expect(200);
    expect(fixed.body.url).toBe('https://www.linkedin.com/jobs/view/2');
    // A stale version is refused.
    const stale = await w.send('hr', 'patch', `/jobs/${job.id}/postings/${p.id}`, {
      url: 'https://www.linkedin.com/jobs/view/3',
      updatedAt: p.updatedAt,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('job_posting.changed');

    const gone = await remove('hr', fixed.body, { reason: 'MISTAKE' }).expect(200);
    expect(gone.body).toMatchObject({
      status: 'REMOVED',
      removedReason: 'MISTAKE',
      removedOn: today,
      removedBy: { id: w.id.hr },
    });
    const again = await w.send('hr', 'patch', `/jobs/${job.id}/postings/${p.id}`, {
      url: 'https://www.linkedin.com/jobs/view/4',
      updatedAt: gone.body.updatedAt,
    });
    expect(again.body.code).toBe('job_posting.removed');
    expect((await remove('hr', gone.body).expect(409)).body.code).toBe('job_posting.removed');
    // Never deleted, even straight in the database.
    await expect(w.prisma.jobPosting.delete({ where: { id: p.id } })).rejects.toThrow();
  });

  it('D11: on hold → take-down reminder on the job and the dashboard list; resumed → repost offered', async () => {
    const j = await w.job(true, 'recruiter');
    const p = (await record('hr', NAUKRI, j.id).expect(201)).body;
    await w.send('hr', 'post', `/jobs/${j.id}/hold`).expect(200);

    const listed = (await postings('hr', j.id).expect(200)).body.items;
    expect(listed[0]).toMatchObject({ id: p.id, takeDown: true });
    const dash = (await w.as.recruiter.get('/api/hiring/job-postings/take-down').expect(200)).body.items as {
      id: string;
      job: { code: string; status: string };
    }[];
    expect(dash.find((x) => x.id === p.id)?.job).toMatchObject({ code: j.code, status: 'ON_HOLD' });
    expect((await record('hr', NAUKRI, j.id).expect(409)).body.code).toBe('job_posting.job_not_open');

    const down = (await remove('hr', listed[0], { reason: 'TAKEN_DOWN' }, j.id).expect(200)).body;
    expect(down).toMatchObject({ status: 'REMOVED', removedReason: 'TAKEN_DOWN', takeDown: false, repost: false });
    const dashAfter = (await w.as.hr.get('/api/hiring/job-postings/take-down').expect(200)).body.items as {
      id: string;
    }[];
    expect(dashAfter.some((x) => x.id === p.id)).toBe(false);
    expect(JSON.stringify((await w.as.hr.get(`/api/hiring/jobs/${j.id}`).expect(200)).body)).toContain(
      'Naukri posting taken down',
    );

    await w.send('hr', 'post', `/jobs/${j.id}/resume`).expect(200);
    expect((await postings('hr', j.id).expect(200)).body.items[0]).toMatchObject({ id: p.id, repost: true });
    await record('hr', NAUKRI, j.id).expect(201);
    const now = (await postings('hr', j.id).expect(200)).body.items as { id: string; repost: boolean }[];
    expect(now.find((x) => x.id === p.id)?.repost).toBe(false);
  });

  it('access: the recruiter sees their job’s postings but cannot write; others are refused', async () => {
    const p = (await postings('hr').expect(200)).body.items[0];
    await postings('recruiter').expect(200);
    expect((await record('recruiter', NAUKRI).expect(403)).body.code).toBe('hiring.full_access_required');
    await remove('recruiter', p).expect(403);
    await postings('employee').expect(403);
    await record('employee', NAUKRI).expect(403);
    await w.as.employee.get('/api/hiring/job-postings/take-down').expect(403);

    // Another recruiter's job: 404 for the recruiter.
    const theirs = await w.job(true, 'taManager');
    await postings('recruiter', theirs.id).expect(404);
    const pTheirs = (await record('hr', NAUKRI, theirs.id).expect(201)).body;
    await w.send('hr', 'post', `/jobs/${theirs.id}/hold`).expect(200);
    const dash = (await w.as.recruiter.get('/api/hiring/job-postings/take-down').expect(200)).body.items as {
      id: string;
    }[];
    expect(dash.some((x) => x.id === pTheirs.id)).toBe(false);
  });
});
