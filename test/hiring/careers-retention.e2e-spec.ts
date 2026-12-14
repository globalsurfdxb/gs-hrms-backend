import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { CareersRetentionService } from '../../src/modules/hiring/application/careers-retention.service.js';
import { CAREERS_CONSENT_VERSION } from '../../src/modules/hiring/domain/careers-apply.js';
import { createTestApp, ORIGIN } from '../app.js';
import { careersStandIns } from '../careers-stand-ins.js';
import { PDF, removeStoredFile, storedFileExists } from '../files.js';
import { hiringWorld } from './hiring-fixtures.js';

// Before the app module is imported: trust one proxy hop, so every application comes from its own IP.
vi.hoisted(() => {
  process.env['TRUST_PROXY_HOPS'] = '1';
});

/* Job distribution B2c (BR-HIR-071, JOB_DISTRIBUTION_PLAN.md D8/D9): the careers page confirmation email
   (APPLICATION_RECEIVED — off by default, Automatic or Off, at most one a day per address, no link) and the retention
   job for applications in HR's inbox. Applications come in through the public form with a stand-in ClamAV and
   Turnstile; the confirmation is read from Mailpit. */
describe('Careers applications: confirmation email and retention', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let standIns: Awaited<ReturnType<typeof careersStandIns>>;
  let job: { id: string; code: string };
  let ipNo = 10;
  const emails: string[] = [];
  const unique = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const MAILPIT = process.env['MAILPIT_API'] ?? 'http://localhost:8025';
  const DAY = 86_400_000;

  async function applyFor(code: string, email = `receipt.${unique()}@example.com`, file: Buffer = PDF) {
    emails.push(email.toLowerCase());
    const fields = {
      name: 'Anjali Varma',
      email,
      phone: `+91 98${Math.floor(10_000_000 + Math.random() * 89_999_999)}`,
      currentCity: 'Kochi',
      experienceYears: '4',
      noticeDays: '30',
      consent: 'true',
      consentVersion: CAREERS_CONSENT_VERSION,
    };
    let req = request(app.getHttpServer())
      .post(`/api/public/careers/${code}/apply`)
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', `198.51.100.${ipNo++}`)
      .set('X-Turnstile-Token', 'good');
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    await req.attach('file', file, { filename: 'Anjali-CV.pdf', contentType: 'application/pdf' }).expect(202);
    return w.prisma.inboundApplication.findFirstOrThrow({
      where: { email: email.toLowerCase(), job: { code } },
      orderBy: { createdAt: 'desc' },
      include: { cvFile: true },
    });
  }

  const setRule = async (mode: 'ASK' | 'AUTO' | 'OFF', status = 200) => {
    const rules = (await w.as.hr.get('/api/hiring/mail/rules').expect(200)).body as {
      key: string;
      updatedAt: string | null;
    }[];
    const r = rules.find((x) => x.key === 'APPLICATION_RECEIVED')!;
    return w
      .send('hr', 'put', '/mail/rules/APPLICATION_RECEIVED', {
        templateId: 'tpl-received',
        mode,
        updatedAt: r.updatedAt ?? undefined,
      })
      .expect(status);
  };

  async function inMailpit(to: string) {
    const r = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)).json()) as {
      messages: { ID: string }[];
    };
    return Promise.all(
      r.messages.map(
        async (m) =>
          (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as {
            Subject: string;
            Text: string;
            To: { Address: string }[];
          },
      ),
    );
  }

  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items as {
      actor: { label: string };
      before?: Record<string, unknown>;
      after?: Record<string, unknown>;
    }[];

  beforeAll(async () => {
    standIns = await careersStandIns();
    app = await createTestApp();
    w = await hiringWorld(app);
    job = await w.job();
  });
  afterAll(async () => {
    delete process.env['TRUST_PROXY_HOPS'];
    await w.prisma.mailStageRule.update({ where: { key: 'APPLICATION_RECEIVED' }, data: { mode: 'OFF' } });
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

  describe('confirmation email (D8)', () => {
    it('is off by default: nothing is sent', async () => {
      const row = await applyFor(job.code);
      expect(row.receiptSentAt).toBeNull();
      expect(await inMailpit(row.email)).toHaveLength(0);
    });

    it('cannot wait as a draft: ASK is refused', async () => {
      const res = await setRule('ASK', 400);
      expect(res.body.code).toBe('mail_rule.mode_not_allowed');
    });

    it('Automatic: sent once, with no link and none of the form’s other details; audited with ids only', async () => {
      await setRule('AUTO');
      const row = await applyFor(job.code);
      expect(row.receiptSentAt).not.toBeNull();
      const mails = await inMailpit(row.email);
      expect(mails).toHaveLength(1);
      expect(mails[0]!.Subject).toBe('We received your application for Network Engineer');
      expect(mails[0]!.Text).toContain('Hi Anjali,');
      expect(mails[0]!.Text).not.toMatch(/offer|documents|feedback/i);
      expect(mails[0]!.Text).not.toContain(row.phone);

      const [a] = await audit('careers.receipt_sent', row.id);
      expect(a?.after).toEqual({ jobCode: job.code });
      expect(JSON.stringify(a)).not.toContain(row.email);
    });

    it('at most one a day per address, across jobs', async () => {
      const email = `receipt.${unique()}@example.com`;
      const other = await w.job();
      const first = await applyFor(job.code, email);
      const second = await applyFor(other.code, email);
      expect(first.receiptSentAt).not.toBeNull();
      expect(second.receiptSentAt).toBeNull();
      expect(await inMailpit(email.toLowerCase())).toHaveLength(1);
      await setRule('OFF');
    });
  });

  describe('retention (BR-HIR-071, D9)', () => {
    const run = (now = new Date()) => app.get(CareersRetentionService).run(now);
    const exists = (id: string) => w.prisma.inboundApplication.findUnique({ where: { id } }).then(Boolean);

    it('deletes discarded and accepted applications 30 days after the decision, with their CVs; audited', async () => {
      const discarded = await applyFor(job.code);
      const accepted = await applyFor(job.code);
      const recent = await applyFor(job.code);
      await w.send('hr', 'post', `/inbound-applications/${discarded.id}/discard`).expect(200);
      await w.send('hr', 'post', `/inbound-applications/${accepted.id}/accept`).expect(200);
      await w.send('hr', 'post', `/inbound-applications/${recent.id}/discard`).expect(200);
      const old = new Date(Date.now() - 31 * DAY);
      await w.prisma.inboundApplication.updateMany({
        where: { id: { in: [discarded.id, accepted.id] } },
        data: { decidedAt: old },
      });

      expect(await run()).toBeGreaterThanOrEqual(2);
      expect(await exists(discarded.id)).toBe(false);
      expect(await exists(accepted.id)).toBe(false);
      expect(await exists(recent.id)).toBe(true);
      expect(await w.prisma.storedFile.findUnique({ where: { id: discarded.cvFileId } })).toBeNull();
      expect(storedFileExists(discarded.cvFile.storageKey)).toBe(false);

      // The accepted one's candidate keeps their own copy of the CV.
      const c = await w.prisma.candidate.findUniqueOrThrow({
        where: { email: accepted.email },
        include: { cvFile: true },
      });
      expect(c.cvFile).not.toBeNull();
      expect(c.cvFile!.id).not.toBe(accepted.cvFileId);

      const [a] = await audit('careers.application_deleted', discarded.id);
      expect(a).toMatchObject({ before: { status: 'DISCARDED', jobId: job.id }, after: { reason: 'decided' } });
      expect(JSON.stringify(a)).not.toContain(discarded.email);
    });

    it('deletes a NEW application with an infected CV 30 days after it came in', async () => {
      const infected = await applyFor(job.code, undefined, Buffer.concat([PDF, Buffer.from('% EVIL\n')]));
      const file = await w.prisma.storedFile.findUniqueOrThrow({ where: { id: infected.cvFileId } });
      expect(file.scanStatus).toBe('INFECTED');
      await run();
      expect(await exists(infected.id)).toBe(true);
      await w.prisma.inboundApplication.update({
        where: { id: infected.id },
        data: { createdAt: new Date(Date.now() - 31 * DAY) },
      });
      await run();
      expect(await exists(infected.id)).toBe(false);
      const [a] = await audit('careers.application_deleted', infected.id);
      expect(a?.after).toEqual({ reason: 'cv_infected' });
    });

    it('deletes NEW applications 6 months after the job closed; never while the job is open', async () => {
      const closing = await w.job();
      const onClosed = await applyFor(closing.code);
      const onOpen = await applyFor(job.code);
      await w.prisma.job.update({ where: { id: closing.id }, data: { status: 'CLOSED' } });

      expect(await exists(onClosed.id)).toBe(true);
      await run(new Date(Date.now() + 150 * DAY));
      expect(await exists(onClosed.id)).toBe(true); // 5 months
      await run(new Date(Date.now() + 200 * DAY));
      expect(await exists(onClosed.id)).toBe(false);
      expect(await exists(onOpen.id)).toBe(true);
      const [a] = await audit('careers.application_deleted', onClosed.id);
      expect(a?.after).toEqual({ reason: 'job_closed' });
    });

    it('removing an accepted candidate’s data deletes the careers application at once', async () => {
      const row = await applyFor(job.code);
      const res = await w.send('hr', 'post', `/inbound-applications/${row.id}/accept`).expect(200);
      const { candidateId, applicationId } = res.body as { candidateId: string; applicationId: string };
      await w
        .send('hr', 'post', `/applications/${applicationId}/exit`, { exit: 'REJECTED', reason: 'Skills mismatch' })
        .expect(200);
      await w.send('hr', 'post', `/candidates/${candidateId}/remove-data`).expect(200);
      expect(await exists(row.id)).toBe(false);
      expect(await w.prisma.storedFile.findUnique({ where: { id: row.cvFileId } })).toBeNull();
      const [a] = await audit('candidate.data_removed', candidateId);
      expect(a?.after).toMatchObject({ careersApplications: 1 });
    });
  });
});
