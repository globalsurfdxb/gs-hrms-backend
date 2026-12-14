import { INestApplication } from '@nestjs/common';

// Before the app module is imported (settings with a default are read then): trust one proxy hop, so each test can
// send from its own IP with X-Forwarded-For.
vi.hoisted(() => {
  process.env['TRUST_PROXY_HOPS'] = '1';
});

import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer, type AddressInfo, type Server } from 'node:net';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { CAREERS_CONSENT_VERSION } from '../../src/modules/hiring/domain/careers-apply.js';
import { createTestApp, ORIGIN } from '../app.js';
import { PDF, removeStoredFile, storedFileExists } from '../files.js';
import { hiringWorld } from './hiring-fixtures.js';

/** A stand-in clamd: FOUND when the streamed bytes hold "EVIL", otherwise OK. */
function fakeClamd(): Promise<Server> {
  const server = createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('data', (data: Buffer) => {
      buf = Buffer.concat([buf, data]);
      if (buf.subarray(buf.length - 4).readUInt32BE(0) !== 0) return;
      socket.end(buf.includes('EVIL') ? 'stream: Fake.Evil FOUND\0' : 'stream: OK\0');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** A stand-in for Cloudflare's siteverify: success only for the token "good" sent with the test secret. */
function fakeTurnstile(): Promise<HttpServer> {
  const server = createHttpServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const form = new URLSearchParams(body);
      const success = form.get('secret') === 'test-secret' && form.get('response') === 'good';
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const port = (s: Server | HttpServer) => (s.address() as AddressInfo).port;
const DOCX = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);

/* Applying on the public careers page (job distribution B2a, BR-HIR-068), with a stand-in ClamAV and Turnstile. Each
   test sends from its own IP (X-Forwarded-For, one proxy hop trusted) so the 5-a-minute limit does not mix tests. */
describe('Careers page — applying (public)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let clamd: Server;
  let turnstile: HttpServer;
  let job: { id: string; code: string };
  let ipNo = 10;
  const unique = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

  const form = (patch: Record<string, string> = {}) => ({
    name: 'Priya Nair',
    email: `apply.${unique()}@example.com`,
    phone: '+971 50 123 4567',
    currentCity: 'Dubai',
    experienceYears: '4.5',
    noticeDays: '30',
    message: 'Five years of SD-WAN work.',
    consent: 'true',
    consentVersion: CAREERS_CONSENT_VERSION,
    ...patch,
  });

  const apply = (
    code: string,
    fields: Record<string, string>,
    opts: { token?: string | null; file?: Buffer; name?: string; type?: string; src?: string; ip?: string } = {},
  ) => {
    const ip = opts.ip ?? `198.51.100.${ipNo++}`;
    let req = request(app.getHttpServer())
      .post(`/api/public/careers/${code}/apply${opts.src ? `?src=${opts.src}` : ''}`)
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', ip);
    if (opts.token !== null) req = req.set('X-Turnstile-Token', opts.token ?? 'good');
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    return req.attach('file', opts.file ?? PDF, {
      filename: opts.name ?? 'Priya-CV.pdf',
      contentType: opts.type ?? 'application/pdf',
    });
  };
  const stored = (email: string) => prisma.inboundApplication.findMany({ where: { email }, include: { cvFile: true } });

  beforeAll(async () => {
    clamd = await fakeClamd();
    turnstile = await fakeTurnstile();
    process.env['CLAMAV_URL'] = `tcp://127.0.0.1:${port(clamd)}`;
    process.env['TURNSTILE_SECRET_KEY'] = 'test-secret';
    process.env['TURNSTILE_VERIFY_URL'] = `http://127.0.0.1:${port(turnstile)}/siteverify`;
    process.env['TRUST_PROXY_HOPS'] = '1';
    app = await createTestApp();
    prisma = app.get(PrismaService);
    w = await hiringWorld(app);
    job = await w.job();
  });
  afterAll(async () => {
    for (const key of ['CLAMAV_URL', 'TURNSTILE_SECRET_KEY', 'TURNSTILE_VERIFY_URL', 'TRUST_PROXY_HOPS'])
      delete process.env[key];
    const rows = await prisma.inboundApplication.findMany({
      where: { email: { startsWith: 'apply.' } },
      include: { cvFile: true },
    });
    await prisma.inboundApplication.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
    for (const r of rows) await removeStoredFile(r.cvFile.storageKey);
    await prisma.storedFile.deleteMany({ where: { id: { in: rows.map((r) => r.cvFileId) } } });
    await app.close();
    await new Promise<void>((done) => clamd.close(() => done()));
    await new Promise<void>((done) => turnstile.close(() => done()));
  });

  it('says on the job page that applying is open', async () => {
    const page = await request(app.getHttpServer()).get(`/api/public/careers/${job.code}`).expect(200);
    expect(page.body.applyOpen).toBe(true);
  });

  it('stores an application with its CV held for the malware scan, then scanned; audited without personal data', async () => {
    const f = form({ email: `Apply.${unique()}@Example.com` });
    const res = await apply(job.code, f, { src: 'naukri', ip: '198.51.100.250' }).expect(202);
    expect(res.body).toEqual({ received: true });

    const [row] = await stored(f.email.toLowerCase());
    expect(row).toMatchObject({
      jobId: job.id,
      source: 'NAUKRI',
      name: 'Priya Nair',
      phone: '+971 50 123 4567',
      noticeDays: 30,
      status: 'NEW',
      consentVersion: CAREERS_CONSENT_VERSION,
    });
    expect(Number(row!.experienceYears)).toBe(4.5);
    // Inline jobs in e2e: the scan ran at once and the stand-in found nothing.
    expect(row!.cvFile).toMatchObject({ purpose: 'CAREERS_CV', uploadedById: null, ownerEmployeeId: null });
    expect(row!.cvFile.scanStatus).toBe('CLEAN');

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'careers.application_received', entityId: row!.id },
    });
    expect(audit).toMatchObject({ actorLabel: 'Candidate (careers page)', ip: '198.51.100.250', module: 'Hiring' });
    const text = JSON.stringify(audit.after);
    for (const personal of [f.email.toLowerCase(), 'Priya', '4567', 'SD-WAN']) expect(text).not.toContain(personal);
  });

  it('records the careers page as the source without a known ?src=, and takes a DOCX', async () => {
    const f = form();
    await apply(job.code, f, {
      src: 'facebook',
      file: DOCX,
      name: 'cv.docx',
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }).expect(202);
    expect((await stored(f.email))[0]?.source).toBe('CAREERS_PAGE');
  });

  it('deletes an infected CV; the application stays with its file INFECTED', async () => {
    const f = form();
    await apply(job.code, f, { file: Buffer.concat([PDF, Buffer.from('EVIL')]) }).expect(202);
    const [row] = await stored(f.email);
    expect(row!.cvFile.scanStatus).toBe('INFECTED');
    expect(storedFileExists(row!.cvFile.storageKey)).toBe(false);
  });

  it('refuses a failed or missing bot check before reading the form', async () => {
    const f = form();
    for (const token of ['bad', null]) {
      const r = await apply(job.code, f, { token }).expect(400);
      expect(r.body.code).toBe('careers.bot_check_failed');
    }
    expect(await stored(f.email)).toHaveLength(0);
  });

  it('answers a job not shown like the careers page: the same 404', async () => {
    const draft = await w.job(false);
    for (const code of [draft.code, 'JOB-999999', 'nonsense']) {
      const r = await apply(code, form()).expect(404);
      expect(r.body.code).toBe('careers.job_not_found');
    }
  });

  it('needs consent to the current notice, a valid CV and only the form fields', async () => {
    const code = async (fields: Record<string, string>, opts = {}, status = 400) =>
      (await apply(job.code, fields, opts).expect(status)).body.code as string;
    expect(await code(form({ consent: 'false' }))).toBe('careers.consent_required');
    expect(await code(form({ consentVersion: '2020-01-01' }))).toBe('careers.consent_outdated');
    expect(await code(form({ phone: '12345678901234567' }))).toBe('careers.invalid_phone');
    expect(await code(form(), { name: 'cv.png', type: 'image/png' })).toBe('file.type_not_allowed');
    expect(await code(form(), { file: Buffer.from('not a pdf') })).toBe('file.type_not_allowed');
    expect(await code({ ...form(), jobId: job.id })).toBe('request.invalid');
    await apply(job.code, form(), { file: Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]) }).expect(413);
  });

  it('needs the HRMS origin', async () => {
    await request(app.getHttpServer())
      .post(`/api/public/careers/${job.code}/apply`)
      .set('X-Turnstile-Token', 'good')
      .field('name', 'Priya Nair')
      .expect(403);
  });

  it('D7: a fourth application from one email in a day is answered the same and not stored', async () => {
    const f = form();
    for (let n = 0; n < 4; n++) await apply(job.code, f).expect(202);
    expect(await stored(f.email)).toHaveLength(3);
    expect(await prisma.auditLog.count({ where: { action: 'careers.application_dropped', entityId: job.id } })).toBe(1);
  });

  it('limits requests to 5 a minute per IP', async () => {
    const ip = '198.51.100.251';
    for (let n = 0; n < 5; n++) await apply(job.code, form({ consent: 'false' }), { ip }).expect(400);
    await apply(job.code, form(), { ip }).expect(429);
  });
});
