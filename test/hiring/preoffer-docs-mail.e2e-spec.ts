import { randomInt, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DocumentsRetentionService } from '../../src/modules/hiring/application/documents-retention.service.js';
import { createTestApp, ORIGIN } from '../app.js';
import { PDF, removeStoredFile, storedFileExists } from '../files.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* Pre-offer documents emails, the recruiter's notice and the 90-day file deletion (hiring step 5a-ii PR 3; D5, Q20 / D9
   decided 2026-12-10). The three documents rules are ASK, so each action leaves a DRAFT for HR carrying the link
   masked; a new link skips the waiting documents emails. The recruiter's notice is delivered when SMTP_URL points at
   Mailpit (docker compose / CI). Every file this suite stores is removed at the end. */
describe('Pre-offer documents emails, notice and retention', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const startedAt = new Date();
  const smtp = !!process.env['SMTP_URL'];
  const MAILPIT = process.env['MAILPIT_API'] ?? 'http://localhost:8025';

  const post = (who: Who, path: string, body?: object) => w.send(who, 'post', path, body);
  const docs = (appId: string, rest = '') => `/applications/${appId}/documents${rest}`;
  const pub = () => request(app.getHttpServer());
  const open = (token: string) => pub().get('/api/public/documents').set('X-Docs-Token', token);
  const candidate = (method: 'put' | 'post', path: string, token: string) =>
    pub()[method](`/api/public/documents${path}`).set('Origin', ORIGIN).set('X-Docs-Token', token);
  const tokenOf = (linkUrl: string) => linkUrl.split('/offer/documents/')[1]!;
  const message = (id: string) => w.prisma.mailMessage.findUniqueOrThrow({ where: { id } });
  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items as {
      actor: { label: string };
      after?: Record<string, unknown>;
    }[];

  /** A name Mailpit can find this run's email by (candidate names are letters and spaces). */
  const uniqueName = () => `Priya ${Array.from({ length: 8 }, () => String.fromCharCode(97 + randomInt(26))).join('')}`;

  /** A Dubai candidate at Offer on a job recruited by the Recruiter persona. */
  async function atOffer() {
    const job = await w.job(true, 'recruiter');
    const c = (await post('hr', '/candidates', w.candidate({ jobId: job.id, name: uniqueName() })).expect(201)).body;
    const appId = c.applications[0].id as string;
    await post('hr', `/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
    return { appId, name: c.name as string };
  }

  /** Asked for and submitted: the passport through the API, the other required items straight into the database. */
  async function submitted() {
    const a = await atOffer();
    const asked = (await post('hr', docs(a.appId), {}).expect(200)).body;
    const token = tokenOf(asked.linkUrl);
    await candidate('put', '/draft', token)
      .send({
        willing: true,
        referralName: 'Meera Nair',
        referralDesignation: 'HR Manager',
        referralPhone: '0501234567',
      })
      .expect(200);
    await candidate('post', '/files', token)
      .field('itemKey', 'passport')
      .attach('file', PDF, { filename: 'passport.pdf', contentType: 'application/pdf' })
      .expect(200);
    for (const key of ['education', 'experience', 'payslips']) await attachDirect(asked.request.id, key);
    await candidate('post', '/submit', token).expect(200);
    return { ...a, requestId: asked.request.id as string, token, asked };
  }

  async function attachDirect(requestId: string, itemKey: string) {
    const file = await w.prisma.storedFile.create({
      data: {
        provider: 'LOCAL',
        storageKey: randomUUID(),
        purpose: 'PREOFFER_DOCUMENT',
        originalName: `${itemKey}.pdf`,
        contentType: 'application/pdf',
        sizeBytes: PDF.byteLength,
      },
    });
    await w.prisma.docFile.create({ data: { requestId, itemKey, fileId: file.id } });
    await w.prisma.docItem.update({
      where: { requestId_key: { requestId, key: itemKey } },
      data: { status: 'RECEIVED' },
    });
  }

  async function mailpit(query: string) {
    for (let i = 0; i < 50; i++) {
      const r = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(query)}`)).json()) as {
        messages: { ID: string }[];
      };
      if (r.messages[0]) {
        return (await (await fetch(`${MAILPIT}/api/v1/message/${r.messages[0].ID}`)).json()) as {
          Subject: string;
          Text: string;
          To: { Address: string }[];
        };
      }
      await new Promise((ok) => setTimeout(ok, 200));
    }
    throw new Error(`No email in Mailpit for ${query}`);
  }

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
    // As the migration made them (another suite may have changed the rules).
    for (const [key, templateId] of [
      ['DOCS_REQUESTED', 'tpl-docs-request'],
      ['DOCS_NEEDS_CHANGES', 'tpl-docs-fix'],
      ['DOCS_VERIFIED', 'tpl-docs-verified'],
    ] as const) {
      await w.prisma.mailStageRule.update({ where: { key }, data: { templateId, mode: 'ASK' } });
    }
  });

  afterAll(async () => {
    const files = await w.prisma.storedFile.findMany({
      where: { createdAt: { gte: startedAt }, provider: 'LOCAL', purpose: 'PREOFFER_DOCUMENT' },
    });
    for (const f of files) await removeStoredFile(f.storageKey);
    await w.prisma.storedFile.deleteMany({ where: { id: { in: files.map((f) => f.id) } } });
    await app.close();
  });

  it('request: a Documents requested draft with the checklist, due date and the link masked; again skips it', async () => {
    const a = await atOffer();
    const first = (await post('hr', docs(a.appId), { dueDate: '2099-01-15' }).expect(200)).body;
    expect(first.mail).toMatchObject({ key: 'DOCS_REQUESTED', status: 'DRAFT', missing: [] });
    const m = await message(first.mail.id);
    expect(m).toMatchObject({ trigger: 'DOCS_REQUESTED', templateId: 'tpl-docs-request' });
    expect(m.body).toContain('- Passport');
    expect(m.body).toContain('15 Jan 2099');
    // L1: the link works through the send-by day when that is more than 14 days away.
    expect(m.body).toContain('The link works until 15 Jan 2099.');
    expect(m.body).toContain('[documents link]');
    expect(m.body).not.toContain(tokenOf(first.linkUrl));
    expect(m.linksCipher).not.toBeNull();

    const again = (await post('hr', docs(a.appId), {}).expect(200)).body;
    expect(again.mail).toMatchObject({ key: 'DOCS_REQUESTED', status: 'DRAFT' });
    expect(await message(first.mail.id)).toMatchObject({ status: 'SKIPPED', errorCode: 'mail.superseded' });
    expect((await audit('mail.superseded', first.mail.id))[0]?.after).toMatchObject({ trigger: 'DOCS_REQUESTED' });
    expect((await w.as.hr.get(`/api/hiring${docs(a.appId)}`).expect(200)).body.mail).toBeNull();
  });

  it('review: sent back → a new link and a Documents sent back draft listing the issues; verified → its own email', async () => {
    const s = await submitted();
    for (const key of ['passport', 'education', 'experience']) {
      await post('hr', docs(s.appId, `/items/${key}/verify`)).expect(200);
    }
    await post('hr', docs(s.appId, '/items/payslips/send-back'), { note: 'Only two months are attached' }).expect(200);
    await post('hr', docs(s.appId, '/referral/verify')).expect(200);
    const back = (await post('hr', docs(s.appId, '/review/complete')).expect(200)).body;
    expect(back.request.status).toBe('NEEDS_CHANGES');
    expect(back.mail).toMatchObject({ key: 'DOCS_NEEDS_CHANGES', status: 'DRAFT', missing: [] });
    const fix = await message(back.mail.id);
    expect(fix.body).toContain('- Last 3 months’ payslips: Only two months are attached');
    expect(fix.body).toContain('[documents link]');
    expect(fix.body).toMatch(/The link works until \d{1,2} [A-Z][a-z]{2} \d{4}\./); // L1: a fresh 14 days
    expect(await message(s.asked.mail.id)).toMatchObject({ status: 'SKIPPED', errorCode: 'mail.superseded' });
    expect((await audit('doc_request.review_completed', s.requestId))[0]?.after).toMatchObject({
      status: 'NEEDS_CHANGES',
      link: 'issued',
    });
    await open(s.token).expect(404);
    const token = tokenOf(back.linkUrl);
    await open(token).expect(200);

    await attachDirect(s.requestId, 'payslips');
    await candidate('post', '/submit', token).expect(200);
    await post('hr', docs(s.appId, '/items/payslips/verify')).expect(200);
    const done = (await post('hr', docs(s.appId, '/review/complete')).expect(200)).body;
    expect(done.request.status).toBe('VERIFIED');
    expect(done.linkUrl).toBeNull();
    expect(done.mail).toMatchObject({ key: 'DOCS_VERIFIED', status: 'DRAFT', missing: [] });
    expect(await message(back.mail.id)).toMatchObject({ status: 'SKIPPED', errorCode: 'mail.superseded' });
  });

  it('waive and decline skip the waiting documents emails; submit and decline tell the job’s recruiter (D5)', async () => {
    const a = await atOffer();
    const asked = (await post('hr', docs(a.appId), {}).expect(200)).body;
    await post('hr', docs(a.appId, '/waive'), { reason: 'Internal transfer' }).expect(200);
    expect(await message(asked.mail.id)).toMatchObject({ status: 'SKIPPED', errorCode: 'mail.superseded' });

    const s = await submitted();
    if (smtp) {
      const sent = await mailpit(`subject:"Documents received: ${s.name}"`);
      const recruiter = await w.prisma.employee.findUniqueOrThrow({
        where: { id: w.id.recruiter },
        select: { email: true },
      });
      expect(sent.To[0]?.Address).toBe(recruiter.email);
      expect(sent.Text).toContain('/hiring/candidates/');
      expect(sent.Text).not.toContain('Meera');
    }

    const b = await atOffer();
    const bAsked = (await post('hr', docs(b.appId), {}).expect(200)).body;
    await candidate('post', '/decline', tokenOf(bAsked.linkUrl))
      .send({ reason: 'Staying with my employer' })
      .expect(204);
    const skipped = await message(bAsked.mail.id);
    expect(skipped).toMatchObject({ status: 'SKIPPED', errorCode: 'mail.superseded' });
    expect((await audit('mail.superseded', bAsked.mail.id))[0]?.actor.label).toBe('Candidate (documents link)');
    if (smtp) {
      const sent = await mailpit(`subject:"Not proceeding: ${b.name}"`);
      expect(sent.Text).toContain('They gave a reason');
      expect(sent.Text).not.toContain('Staying with my employer');
    }
  });

  it('Q20: deletes the files 90 days after the application ended, keeps the request; a recent end keeps them', async () => {
    const old = await submitted();
    const recent = await submitted();
    for (const s of [old, recent]) {
      await post('hr', `/applications/${s.appId}/exit`, { exit: 'REJECTED', reason: 'Skills mismatch' }).expect(200);
    }
    // Backdate the old one's end. The stage history is append-only (trigger), so the test lifts it for this one update.
    await w.prisma.$executeRaw`ALTER TABLE application_stage_changes DISABLE TRIGGER USER`;
    try {
      await w.prisma.stageChange.updateMany({
        where: { applicationId: old.appId, to: 'REJECTED' },
        data: { at: new Date(Date.now() - 91 * 86_400_000) },
      });
    } finally {
      await w.prisma.$executeRaw`ALTER TABLE application_stage_changes ENABLE TRIGGER USER`;
    }
    const passport = (id: string) =>
      w.prisma.docFile.findFirstOrThrow({ where: { requestId: id, itemKey: 'passport' }, select: { file: true } });
    const oldPassport = (await passport(old.requestId)).file;

    await app.get(DocumentsRetentionService).purge();

    expect(await w.prisma.docFile.count({ where: { requestId: old.requestId } })).toBe(0);
    expect(await w.prisma.storedFile.count({ where: { id: oldPassport.id } })).toBe(0);
    expect(storedFileExists(oldPassport.storageKey)).toBe(false);
    const kept = (await w.as.hr.get(`/api/hiring${docs(old.appId)}`).expect(200)).body;
    expect(kept.request.filesDeletedAt).toEqual(expect.any(String));
    expect(kept.request.items.find((i: { key: string }) => i.key === 'passport')).toMatchObject({ files: [] });
    expect(kept.viewer.canDownload).toBe(false);
    const row = (await audit('doc_request.files_purged', old.requestId))[0];
    expect(row).toMatchObject({ actor: { label: expect.any(String) }, after: { files: 4 } });
    expect(await audit('file.deleted', oldPassport.id)).toHaveLength(1);

    expect(await w.prisma.docFile.count({ where: { requestId: recent.requestId } })).toBe(4);
  });
});
