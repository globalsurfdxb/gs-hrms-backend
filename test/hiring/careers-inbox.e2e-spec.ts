import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { CAREERS_CONSENT_VERSION } from '../../src/modules/hiring/domain/careers-apply.js';
import { createTestApp, ORIGIN } from '../app.js';
import { careersStandIns } from '../careers-stand-ins.js';
import { PDF, removeStoredFile } from '../files.js';
import { hiringWorld } from './hiring-fixtures.js';

// Before the app module is imported: trust one proxy hop, so every application comes from its own IP.
vi.hoisted(() => {
  process.env['TRUST_PROXY_HOPS'] = '1';
});

/* HR's inbox of careers page applications (job distribution B2b, BR-HIR-069): list and CV scoped to the caller's
   jobs, accept (a new candidate, or the matching one added to the job — D5) and discard. Applications come in through
   the public apply form with a stand-in ClamAV and Turnstile. */
describe('Careers inbox', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let standIns: Awaited<ReturnType<typeof careersStandIns>>;
  let job: { id: string; code: string };
  let ipNo = 10;
  const emails: string[] = [];
  const unique = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

  /** Applies through the public form; returns the inbox row's id. */
  async function applyFor(
    code: string,
    patch: Record<string, string> = {},
    file: Buffer = PDF,
    src = 'linkedin',
  ): Promise<string> {
    const email = patch['email'] ?? `inbox.${unique()}@example.com`;
    emails.push(email.toLowerCase());
    const fields = {
      name: 'Rahul Menon',
      email,
      phone: `+91 98${Math.floor(10_000_000 + Math.random() * 89_999_999)}`,
      currentCity: 'Kochi',
      experienceYears: '6',
      noticeDays: '60',
      message: 'Keen on this role.',
      consent: 'true',
      consentVersion: CAREERS_CONSENT_VERSION,
      ...patch,
    };
    let req = request(app.getHttpServer())
      .post(`/api/public/careers/${code}/apply?src=${src}`)
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', `203.0.113.${ipNo++}`)
      .set('X-Turnstile-Token', 'good');
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    await req.attach('file', file, { filename: 'Rahul-CV.pdf', contentType: 'application/pdf' }).expect(202);
    const row = await w.prisma.inboundApplication.findFirstOrThrow({
      where: { email: email.toLowerCase(), job: { code } },
      orderBy: { createdAt: 'desc' },
    });
    return row.id;
  }

  const inbox = (who: 'hr' | 'recruiter' | 'taManager' | 'employee', query = '') =>
    w.as[who].get(`/api/hiring/inbound-applications${query}`);
  const decide = (who: 'hr' | 'recruiter' | 'taManager', id: string, action: 'accept' | 'discard') =>
    w.as[who].post(`/api/hiring/inbound-applications/${id}/${action}`).set('Origin', ORIGIN);

  beforeAll(async () => {
    standIns = await careersStandIns();
    app = await createTestApp();
    w = await hiringWorld(app);
    job = await w.job();
  });
  afterAll(async () => {
    delete process.env['TRUST_PROXY_HOPS'];
    const rows = await w.prisma.inboundApplication.findMany({
      where: { email: { in: emails } },
      include: { cvFile: true },
    });
    await w.prisma.inboundApplication.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
    for (const r of rows) await removeStoredFile(r.cvFile.storageKey);
    await w.prisma.storedFile.deleteMany({ where: { id: { in: rows.map((r) => r.cvFileId) } } });
    await app.close();
    await standIns.stop();
  });

  it('lists new applications per job with the CV’s scan, for HR', async () => {
    const id = await applyFor(job.code);
    const res = await inbox('hr', `?jobId=${job.id}`).expect(200);
    const row = res.body.items.find((i: { id: string }) => i.id === id);
    expect(row).toMatchObject({
      job: { id: job.id, code: job.code, title: 'Network Engineer' },
      source: 'LINKEDIN',
      name: 'Rahul Menon',
      currentCity: 'Kochi',
      experienceYears: 6,
      noticeDays: 60,
      status: 'NEW',
      match: null,
      cv: { fileName: 'Rahul-CV.pdf', contentType: 'application/pdf', scan: 'CLEAN' },
      candidateId: null,
      decidedBy: null,
    });
    const one = await w.as.hr.get(`/api/hiring/inbound-applications/${id}`).expect(200);
    expect(one.body.id).toBe(id);
  });

  it('serves the CV only once the scan passed it; audited', async () => {
    const id = await applyFor(job.code);
    const cv = await w.as.hr.get(`/api/hiring/inbound-applications/${id}/cv`).expect(200);
    expect(cv.headers['content-disposition']).toContain('attachment');
    expect(Buffer.from(cv.body as Buffer).equals(PDF)).toBe(true);

    const row = await w.prisma.inboundApplication.findUniqueOrThrow({ where: { id } });
    await w.prisma.storedFile.update({ where: { id: row.cvFileId }, data: { scanStatus: 'PENDING', scannedAt: null } });
    const pending = await w.as.hr.get(`/api/hiring/inbound-applications/${id}/cv`).expect(409);
    expect(pending.body.code).toBe('file.scan_pending');
    const accept = await decide('hr', id, 'accept').expect(409);
    expect(accept.body.code).toBe('inbound.cv_pending');
  });

  it('accepts: a new candidate on the job with the source, consent time, a copy of the CV and the message', async () => {
    const email = `Inbox.${unique()}@Example.com`;
    const id = await applyFor(job.code, { email }, PDF, 'naukri');
    const res = await decide('hr', id, 'accept').expect(200);
    expect(res.body).toMatchObject({ status: 'ACCEPTED', decidedBy: { id: w.id.hr } });
    const { candidateId, applicationId } = res.body as { candidateId: string; applicationId: string };

    const c = await w.as.hr.get(`/api/hiring/candidates/${candidateId}`).expect(200);
    expect(c.body).toMatchObject({
      name: 'Rahul Menon',
      email: email.toLowerCase(),
      source: 'NAUKRI',
      currentCity: 'Kochi',
    });
    expect(c.body.cv).toMatchObject({ fileName: 'Rahul-CV.pdf', contentType: 'application/pdf' });
    expect(c.body.applications).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: applicationId, stage: 'APPLIED' })]),
    );
    expect(JSON.stringify(c.body.notes)).toContain('Message sent with the careers page application');

    const stored = await w.prisma.candidate.findUniqueOrThrow({
      where: { id: candidateId },
      include: { cvFile: true },
    });
    const inbound = await w.prisma.inboundApplication.findUniqueOrThrow({ where: { id } });
    expect(stored.consentGivenAt.toISOString()).toBe(inbound.consentAt.toISOString());
    expect(stored.cvFile).toMatchObject({ purpose: 'CANDIDATE_CV', uploadedById: w.id.hr });
    expect(stored.cvFileId).not.toBe(inbound.cvFileId);

    const again = await decide('hr', id, 'accept').expect(409);
    expect(again.body.code).toBe('inbound.decided');
    const audit = await w.prisma.auditLog.findFirstOrThrow({
      where: { action: 'careers.application_accepted', entityId: id },
    });
    expect(JSON.stringify(audit.after)).not.toContain('Rahul');
  });

  it('D5: a match on file is added to the job without changing their details, and flagged when already on it', async () => {
    const other = await w.job();
    const existing = await w
      .send('hr', 'post', '/candidates', w.candidate({ jobId: other.id, name: 'Rahul K Menon' }))
      .expect(201);
    const email = existing.body.email as string;

    const id = await applyFor(job.code, { email, name: 'R. Menon' });
    const listed = (await inbox('hr', `?jobId=${job.id}`).expect(200)).body.items.find(
      (i: { id: string }) => i.id === id,
    );
    expect(listed.match).toEqual({ candidateId: existing.body.id, name: 'Rahul K Menon', alreadyOnJob: false });

    const res = await decide('hr', id, 'accept').expect(200);
    expect(res.body.candidateId).toBe(existing.body.id);
    const c = await w.as.hr.get(`/api/hiring/candidates/${existing.body.id}`).expect(200);
    expect(c.body.name).toBe('Rahul K Menon');
    expect(c.body.source).toBe('LINKEDIN');
    expect(c.body.applications.map((a: { job: { id: string } }) => a.job.id)).toEqual(
      expect.arrayContaining([job.id, other.id]),
    );
    expect(c.body.cv).toMatchObject({ fileName: 'Rahul-CV.pdf' }); // they had none: copied

    // Applying again to the same job: flagged, and accepting is refused.
    const twice = await applyFor(job.code, { email });
    const row = (await inbox('hr', `?jobId=${job.id}`).expect(200)).body.items.find(
      (i: { id: string }) => i.id === twice,
    );
    expect(row.match.alreadyOnJob).toBe(true);
    expect((await decide('hr', twice, 'accept').expect(409)).body.code).toBe('application.already_applied');
  });

  it('an infected CV can only be discarded; a decision is final', async () => {
    const id = await applyFor(job.code, {}, Buffer.concat([PDF, Buffer.from('EVIL')]));
    const row = (await w.as.hr.get(`/api/hiring/inbound-applications/${id}`).expect(200)).body;
    expect(row.cv.scan).toBe('INFECTED');
    expect((await w.as.hr.get(`/api/hiring/inbound-applications/${id}/cv`).expect(409)).body.code).toBe(
      'file.infected',
    );
    expect((await decide('hr', id, 'accept').expect(409)).body.code).toBe('inbound.cv_infected');
    const res = await decide('hr', id, 'discard').expect(200);
    expect(res.body).toMatchObject({ status: 'DISCARDED', decidedBy: { id: w.id.hr } });
    expect((await decide('hr', id, 'discard').expect(409)).body.code).toBe('inbound.decided');
    const discarded = (await inbox('hr', `?jobId=${job.id}&status=DISCARDED`).expect(200)).body.items;
    expect(discarded.map((i: { id: string }) => i.id)).toContain(id);
  });

  it('refuses accepting to a job that is no longer open', async () => {
    const held = await w.job();
    const id = await applyFor(held.code);
    await w.send('hr', 'post', `/jobs/${held.id}/hold`, {}).expect(200);
    expect((await decide('hr', id, 'accept').expect(409)).body.code).toBe('application.job_not_open');
  });

  it('BR-HIR-022: a recruiter sees and decides only their own jobs’ applications; a match they may not see is refused', async () => {
    const theirs = await w.job(true, 'recruiter');
    const mine = await applyFor(theirs.code);
    const notMine = await applyFor(job.code);

    const list = (await inbox('recruiter').expect(200)).body.items.map((i: { id: string }) => i.id);
    expect(list).toContain(mine);
    expect(list).not.toContain(notMine);
    await w.as.recruiter.get(`/api/hiring/inbound-applications/${notMine}`).expect(404);
    await w.as.recruiter.get(`/api/hiring/inbound-applications/${notMine}/cv`).expect(404);
    await decide('recruiter', notMine, 'accept').expect(404);
    await decide('recruiter', notMine, 'discard').expect(404);

    // Someone on file only on another team's job: not named, and accepting is left to HR.
    const elsewhere = await w.send('hr', 'post', '/candidates', w.candidate({ jobId: job.id })).expect(201);
    const dup = await applyFor(theirs.code, { email: elsewhere.body.email as string });
    const row = (await inbox('recruiter', `?jobId=${theirs.id}`).expect(200)).body.items.find(
      (i: { id: string }) => i.id === dup,
    );
    expect(row.match).toEqual({ candidateId: null, name: null, alreadyOnJob: false });
    const refused = await decide('recruiter', dup, 'accept').expect(409);
    expect(refused.body.code).toBe('candidate.duplicate');
    expect(refused.body.details).toBeUndefined();

    // Their own: accepted.
    await decide('recruiter', mine, 'accept').expect(200);
  });

  it('needs Candidates permissions', async () => {
    const id = await applyFor(job.code);
    await inbox('employee').expect(403);
    await w.as.employee.get(`/api/hiring/inbound-applications/${id}`).expect(403);
    await w.as.employee.post(`/api/hiring/inbound-applications/${id}/discard`).set('Origin', ORIGIN).expect(403);
    await w.as.teamLead.get('/api/hiring/inbound-applications').expect(403);
  });
});
