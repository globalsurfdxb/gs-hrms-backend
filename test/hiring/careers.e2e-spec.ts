import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN } from '../app.js';
import { hiringWorld } from './hiring-fixtures.js';

/* The public careers page (Q29 B1, BR-HIR-067; JOB_DISTRIBUTION_PLAN.md D1–D4). No sign-in. Only OPEN, listed jobs
   before their closing date; everything else is the same 404 as an unknown code; only the public fields. */
describe('Careers page (public)', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const pub = () => request(app.getHttpServer());
  const listed = async () =>
    ((await pub().get('/api/public/careers').expect(200)).body.jobs as { code: string }[]).map((j) => j.code);

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });
  afterAll(async () => {
    await app.close();
  });

  it('shows a new open job without sign-in, with only the public fields', async () => {
    const job = await w.job();
    const detail = await w.as.hr.get(`/api/hiring/jobs/${job.id}`).expect(200);
    expect(detail.body.listed).toBe(true);

    const list = await pub().get('/api/public/careers').expect(200);
    expect(list.headers['cache-control']).toBe('public, max-age=60');
    const row = list.body.jobs.find((j: { code: string }) => j.code === job.code);
    expect(Object.keys(row).sort()).toEqual(
      [
        'closingDate',
        'code',
        'company',
        'department',
        'employmentType',
        'expMax',
        'expMin',
        'location',
        'postedOn',
        'title',
      ].sort(),
    );

    const page = (await pub().get(`/api/public/careers/${job.code}`).expect(200)).body;
    expect(page).toMatchObject({ code: job.code, title: detail.body.title, closingDate: detail.body.closingDate });
    expect(page.description).toBe(detail.body.description);
    expect(Object.keys(page.location).sort()).toEqual(['city', 'id', 'name']);
    // D4: never the budget, the requisition, people or internal ids.
    const text = JSON.stringify(page);
    for (const leak of [
      'budget',
      'requisition',
      'hiringManager',
      'recruiter',
      'panel',
      'candidates',
      job.id,
      'timezone',
    ]) {
      expect(text).not.toContain(leak);
    }
  });

  it('keeps the apply form closed without a malware scanner and a bot check (BR-HIR-068)', async () => {
    const job = await w.job();
    const page = await pub().get(`/api/public/careers/${job.code}`).expect(200);
    expect(page.body.applyOpen).toBe(false);
    const r = await pub()
      .post(`/api/public/careers/${job.code}/apply`)
      .set('Origin', ORIGIN)
      .set('X-Turnstile-Token', 'anything')
      .field('name', 'Priya Nair')
      .expect(503);
    expect(r.body.code).toBe('careers.apply_closed');
  });

  it('hides an unlisted job, a draft, a job on hold and a closed one — the same 404 as an unknown code', async () => {
    const notFound = async (code: string) => {
      const r = await pub().get(`/api/public/careers/${code}`).expect(404);
      expect(r.body.code).toBe('careers.job_not_found');
    };
    const draft = await w.job(false);
    await notFound(draft.code);

    const job = await w.job();
    const before = (await w.as.hr.get(`/api/hiring/jobs/${job.id}`).expect(200)).body;
    const off = await w
      .send('hr', 'patch', `/jobs/${job.id}`, { updatedAt: before.updatedAt, listed: false })
      .expect(200);
    expect(off.body.listed).toBe(false);
    expect(off.body.history.at(-1).text).toBe('Details changed: careers page listing');
    await notFound(job.code);
    expect(await listed()).not.toContain(job.code);

    await w.send('hr', 'patch', `/jobs/${job.id}`, { updatedAt: off.body.updatedAt, listed: true }).expect(200);
    await pub().get(`/api/public/careers/${job.code}`).expect(200);
    await w.send('hr', 'post', `/jobs/${job.id}/hold`, {}).expect(200);
    await notFound(job.code);
    await w.send('hr', 'post', `/jobs/${job.id}/resume`, {}).expect(200);
    await pub().get(`/api/public/careers/${job.code}`).expect(200);
    await w.send('hr', 'post', `/jobs/${job.id}/close`, {}).expect(200);
    await notFound(job.code);
    expect(await listed()).not.toContain(job.code);

    await notFound('JOB-999999');
    await notFound('not-a-code');
  });

  it('hides a job once its closing date has passed, even before the hourly close', async () => {
    const job = await w.job();
    await w.prisma.job.update({ where: { id: job.id }, data: { closingDate: new Date('2026-01-01') } });
    await pub().get(`/api/public/careers/${job.code}`).expect(404);
    expect(await listed()).not.toContain(job.code);
  });

  it('filters by location and refuses a malformed one', async () => {
    const job = await w.job();
    const loc = (await pub().get(`/api/public/careers/${job.code}`).expect(200)).body.location.id;
    const here = (await pub().get(`/api/public/careers?locationId=${loc}`).expect(200)).body.jobs;
    expect(here.every((j: { location: { id: string } }) => j.location.id === loc)).toBe(true);
    expect(here.map((j: { code: string }) => j.code)).toContain(job.code);
    const elsewhere = (await pub().get('/api/public/careers?locationId=nowhere').expect(200)).body.jobs;
    expect(elsewhere).toEqual([]);
    await pub().get('/api/public/careers?locationId=../x').expect(400);
  });

  it('a new job can start off the careers page (D3)', async () => {
    const r = await w
      .send(
        'hr',
        'post',
        `/requisitions/${await w.approvedRequisition()}/job`,
        w.jobBody({ publish: true, listed: false }),
      )
      .expect(201);
    expect(r.body.listed).toBe(false);
    await pub().get(`/api/public/careers/${r.body.code}`).expect(404);
  });
});
