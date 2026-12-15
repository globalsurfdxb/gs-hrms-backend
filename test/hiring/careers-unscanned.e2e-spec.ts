import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { CAREERS_CONSENT_VERSION } from '../../src/modules/hiring/domain/careers-apply.js';
import { createTestApp, ORIGIN } from '../app.js';
import { careersStandIns } from '../careers-stand-ins.js';
import { PDF, removeStoredFile } from '../files.js';
import { hiringWorld } from './hiring-fixtures.js';

// Before the app module is imported (settings with a default are read then): trust one proxy hop, so every
// application comes from its own IP, and accept unscanned CVs.
vi.hoisted(() => {
  process.env['TRUST_PROXY_HOPS'] = '1';
  process.env['CAREERS_ALLOW_UNSCANNED_CVS'] = 'true';
});

/* BR-HIR-068 temporary accepted risk (decided 2026-12-15, until the move to Azure): no malware scanner, but
   CAREERS_ALLOW_UNSCANNED_CVS=true — the apply form opens with Turnstile alone, CVs are stored NOT_SCANNED, and HR sees
   that, can open the CV and accept the application. */
describe('Careers page — applying without a malware scanner (CAREERS_ALLOW_UNSCANNED_CVS)', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let standIns: Awaited<ReturnType<typeof careersStandIns>>;
  let job: { id: string; code: string };
  let ipNo = 10;
  const emails: string[] = [];
  const unique = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

  async function applyFor(code: string): Promise<string> {
    const email = `unscanned.${unique()}@example.com`;
    emails.push(email);
    const fields = {
      name: 'Anil Kumar',
      email,
      phone: `+91 97${Math.floor(10_000_000 + Math.random() * 89_999_999)}`,
      experienceYears: '3',
      noticeDays: '30',
      consent: 'true',
      consentVersion: CAREERS_CONSENT_VERSION,
    };
    let req = request(app.getHttpServer())
      .post(`/api/public/careers/${code}/apply`)
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', `192.0.2.${ipNo++}`)
      .set('X-Turnstile-Token', 'good');
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    await req.attach('file', PDF, { filename: 'Anil-CV.pdf', contentType: 'application/pdf' }).expect(202);
    const row = await w.prisma.inboundApplication.findFirstOrThrow({ where: { email, job: { code } } });
    return row.id;
  }

  beforeAll(async () => {
    standIns = await careersStandIns();
    delete process.env['CLAMAV_URL'];
    app = await createTestApp();
    w = await hiringWorld(app);
    job = await w.job();
  });
  afterAll(async () => {
    delete process.env['TRUST_PROXY_HOPS'];
    delete process.env['CAREERS_ALLOW_UNSCANNED_CVS'];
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

  it('says on the job page that applying is open', async () => {
    const page = await request(app.getHttpServer()).get(`/api/public/careers/${job.code}`).expect(200);
    expect(page.body.applyOpen).toBe(true);
  });

  it('stores the CV NOT_SCANNED, shows it so to HR, serves it and lets HR accept', async () => {
    const id = await applyFor(job.code);
    const row = await w.prisma.inboundApplication.findUniqueOrThrow({ where: { id }, include: { cvFile: true } });
    expect(row.cvFile).toMatchObject({ purpose: 'CAREERS_CV', scanStatus: 'NOT_SCANNED', scannedAt: null });

    const one = await w.as.hr.get(`/api/hiring/inbound-applications/${id}`).expect(200);
    expect(one.body.cv.scan).toBe('NOT_SCANNED');
    await w.as.hr.get(`/api/hiring/inbound-applications/${id}/cv`).expect(200);

    const res = await w.as.hr.post(`/api/hiring/inbound-applications/${id}/accept`).set('Origin', ORIGIN).expect(200);
    expect(res.body.status).toBe('ACCEPTED');
  });

  it('still refuses a failed bot check', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/public/careers/${job.code}/apply`)
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', '192.0.2.200')
      .set('X-Turnstile-Token', 'bad')
      .field('name', 'X')
      .expect(400);
    expect(res.body.code).toBe('careers.bot_check_failed');
  });
});
