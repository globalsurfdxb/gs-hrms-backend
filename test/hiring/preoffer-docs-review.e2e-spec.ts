import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN } from '../app.js';
import { PDF, removeStoredFile } from '../files.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* HR's review of pre-offer documents (hiring step 5a-ii PR 2, BR-HIR-024; D1, D3 decided 2026-12-10): verify or send
   back each item with files and the referral while SUBMITTED, then complete the review — VERIFIED clears the offer
   gate, NEEDS_CHANGES sends the candidate a new link (PR 3). Files are downloaded through the API, audited. Every
   file this suite stores is removed at the end. */
describe('Pre-offer documents review (HR) API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const startedAt = new Date();
  const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  const get = (who: Who, path: string) => w.as[who].get(`/api/hiring${path}`);
  const post = (who: Who, path: string, body?: object) => w.send(who, 'post', path, body);
  const docs = (appId: string, rest = '') => `/applications/${appId}/documents${rest}`;
  const pub = () => request(app.getHttpServer());
  const open = (token: string) => pub().get('/api/public/documents').set('X-Docs-Token', token);
  const candidate = (method: 'put' | 'post' | 'delete', path: string, token: string) =>
    pub()[method](`/api/public/documents${path}`).set('Origin', ORIGIN).set('X-Docs-Token', token);
  const upload = (token: string, itemKey: string) =>
    candidate('post', '/files', token)
      .field('itemKey', itemKey)
      .attach('file', PDF, { filename: `${itemKey}.pdf`, contentType: 'application/pdf' });
  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items as {
      actor: { label: string };
      after?: Record<string, unknown>;
    }[];
  type Item = { key: string; status: string; note: string | null; files: { id: string }[]; verified: unknown };
  const itemOf = (body: { items: Item[] }, key: string) => body.items.find((i) => i.key === key)!;

  /** A Dubai candidate at Offer whose documents were asked for and submitted (passport, education, experience,
      payslips; no visa or resignation) with a referral. */
  async function submitted(recruiter: Who = 'taManager') {
    const job = await w.job(true, recruiter);
    const c = (await post('hr', '/candidates', w.candidate({ jobId: job.id })).expect(201)).body;
    const appId = c.applications[0].id as string;
    await post('hr', `/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
    const asked = (await post('hr', docs(appId), {}).expect(200)).body;
    const token = asked.linkUrl.split('/offer/documents/')[1] as string;
    await candidate('put', '/draft', token)
      .send({
        willing: true,
        referralName: 'Meera Nair',
        referralDesignation: 'HR Manager',
        referralPhone: '0501234567',
      })
      .expect(200);
    // The passport through the API (the download test reads it); the rest straight into the database, so the suite
    // stays under the per-IP upload limit (20 a minute).
    await upload(token, 'passport').expect(200);
    for (const key of ['education', 'experience', 'payslips']) await attachDirect(asked.request.id, key);
    await candidate('post', '/submit', token).expect(200);
    return { appId, requestId: asked.request.id as string, token };
  }

  /** A file row on an item without the API (no bytes — only the review reads these). */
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

  const verifyAll = async (appId: string, keys = ['passport', 'education', 'experience', 'payslips']) => {
    for (const key of keys) await post('hr', docs(appId, `/items/${key}/verify`)).expect(200);
    await post('hr', docs(appId, '/referral/verify')).expect(200);
  };

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });

  afterAll(async () => {
    const files = await w.prisma.storedFile.findMany({
      where: { createdAt: { gte: startedAt }, provider: 'LOCAL', purpose: 'PREOFFER_DOCUMENT' },
    });
    for (const f of files) await removeStoredFile(f.storageKey);
    await w.prisma.storedFile.deleteMany({ where: { id: { in: files.map((f) => f.id) } } });
    await app.close();
  });

  it('reviews only a SUBMITTED request; shows the review buttons then', async () => {
    const job = await w.job();
    const c = (await post('hr', '/candidates', w.candidate({ jobId: job.id })).expect(201)).body;
    const appId = c.applications[0].id as string;
    await post('hr', `/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
    await post('hr', docs(appId, '/items/passport/verify')).expect(404);
    const asked = (await post('hr', docs(appId), {}).expect(200)).body;
    expect(asked.viewer).toMatchObject({ canReview: false, canDownload: true });
    expect((await post('hr', docs(appId, '/review/complete')).expect(409)).body.code).toBe('documents.not_submitted');

    const s = await submitted();
    expect((await get('hr', docs(s.appId)).expect(200)).body.viewer.canReview).toBe(true);
  });

  it('D1: decide every item with files and the referral, then complete — sent back → NEEDS_CHANGES, fixed → VERIFIED', async () => {
    const s = await submitted();
    expect((await post('hr', docs(s.appId, '/items/visa/verify')).expect(409)).body.code).toBe('documents.item_empty');
    expect((await post('hr', docs(s.appId, '/items/nope/verify')).expect(404)).body.code).toBe(
      'document_item.not_found',
    );
    await post('hr', docs(s.appId, '/items/payslips/send-back'), { note: '  ' }).expect(400);

    await post('hr', docs(s.appId, '/items/passport/verify')).expect(200);
    const incomplete = (await post('hr', docs(s.appId, '/review/complete')).expect(409)).body;
    expect(incomplete.code).toBe('documents.review_incomplete');
    expect(incomplete.details.undecided).toEqual([
      'Education certificates',
      'Experience letters',
      'Last 3 months’ payslips',
      'Referral',
    ]);

    await verifyAll(s.appId, ['education', 'experience']);
    const sentBack = (
      await post('hr', docs(s.appId, '/items/payslips/send-back'), { note: 'Only two months are attached' }).expect(200)
    ).body;
    expect(itemOf(sentBack.request, 'payslips')).toMatchObject({
      status: 'REJECTED',
      note: 'Only two months are attached',
    });
    expect(itemOf(sentBack.request, 'passport').verified).toMatchObject({ by: { employeeCode: expect.any(String) } });
    const done = (await post('hr', docs(s.appId, '/review/complete')).expect(200)).body;
    expect(done.request.status).toBe('NEEDS_CHANGES');
    expect(done.cleared).toBe(false);
    expect(await audit('doc_request.review_completed', s.requestId)).toHaveLength(1);

    // A new link (PR 3: the Documents sent back email carries it); the earlier one stops working. The candidate sees
    // what to fix; verified items are locked.
    const fix = (done.linkUrl as string).split('/offer/documents/')[1]!;
    expect((await open(s.token).expect(404)).body.code).toBe('docs_link.invalid');
    const page = (await open(fix).expect(200)).body;
    expect(page).toMatchObject({ status: 'NEEDS_CHANGES', canEdit: true });
    expect(itemOf(page, 'payslips')).toMatchObject({ status: 'REJECTED', note: 'Only two months are attached' });
    const passportFile = itemOf(page, 'passport').files[0]!.id;
    expect((await candidate('delete', `/files/${passportFile}`, fix).expect(409)).body.code).toBe(
      'docs_link.item_verified',
    );
    expect((await candidate('put', '/draft', fix).send({ referralName: 'X' }).expect(409)).body.code).toBe(
      'docs_link.referral_verified',
    );
    expect((await candidate('post', '/submit', fix).expect(400)).body.details.problems).toEqual([
      'Last 3 months’ payslips: replace the file the HR team sent back',
    ]);
    await upload(fix, 'payslips').expect(200);
    await candidate('post', '/submit', fix).expect(200);

    // Second round: only the changed item is undecided.
    expect((await post('hr', docs(s.appId, '/review/complete')).expect(409)).body.details.undecided).toEqual([
      'Last 3 months’ payslips',
    ]);
    await post('hr', docs(s.appId, '/items/payslips/verify')).expect(200);
    const verified = (await post('hr', docs(s.appId, '/review/complete')).expect(200)).body;
    expect(verified.request.status).toBe('VERIFIED');
    expect(verified.request.verified).toMatchObject({ by: { employeeCode: expect.any(String) } });
    expect(verified.cleared).toBe(true);
    expect(verified.viewer.canReview).toBe(false);
    expect((await open(fix).expect(404)).body.code).toBe('docs_link.invalid');

    // BR-HIR-011: the offer may now be created.
    await post('hr', `/applications/${s.appId}/offer`, {
      lines: [{ label: 'Basic', amount: '9000' }],
      joiningDate: future(40),
      probationMonths: 6,
      expiryDate: future(7),
    }).expect(201);
  });

  it('a sent-back referral opens again once the candidate changes it', async () => {
    const s = await submitted();
    await verifyAll(s.appId, ['passport', 'education', 'experience', 'payslips']);
    await post('hr', docs(s.appId, '/referral/send-back'), { note: 'The phone number does not answer' }).expect(200);
    const fix = (await post('hr', docs(s.appId, '/review/complete')).expect(200)).body.linkUrl.split(
      '/offer/documents/',
    )[1];
    const page = (await open(fix).expect(200)).body;
    expect(page.referral).toMatchObject({ status: 'REJECTED', note: 'The phone number does not answer' });
    const changed = (await candidate('put', '/draft', fix).send({ referralPhone: '+971 4 555 0101' }).expect(200)).body;
    expect(changed.referral.status).toBe('PENDING');
    await candidate('post', '/submit', fix).expect(200);
    await post('hr', docs(s.appId, '/referral/verify')).expect(200);
    expect((await post('hr', docs(s.appId, '/review/complete')).expect(200)).body.request.status).toBe('VERIFIED');
  });

  it('HR downloads a file through the API as an attachment, audited; another application’s file is 404', async () => {
    const s = await submitted();
    const fileId = itemOf((await get('hr', docs(s.appId)).expect(200)).body.request, 'passport').files[0]!.id;
    const res = await get('hr', docs(s.appId, `/files/${fileId}`))
      .buffer(true)
      .expect(200);
    expect(Buffer.from(res.body as Buffer).equals(PDF)).toBe(true);
    expect(res.headers['content-disposition']).toContain("attachment; filename*=UTF-8''passport.pdf");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect((await audit('file.downloaded', fileId))[0]).toMatchObject({ actor: { label: expect.any(String) } });

    const other = await submitted();
    expect((await get('hr', docs(other.appId, `/files/${fileId}`)).expect(404)).body.code).toBe(
      'document_file.not_found',
    );
  });

  it('access: no Offers permission → 403; a Recruiter on another job → 404', async () => {
    const s = await submitted();
    const fileId = itemOf((await get('hr', docs(s.appId)).expect(200)).body.request, 'passport').files[0]!.id;
    for (const who of ['teamLead', 'employee', 'officeAdmin'] as const) {
      await post(who, docs(s.appId, '/items/passport/verify')).expect(403);
      await post(who, docs(s.appId, '/review/complete')).expect(403);
      await get(who, docs(s.appId, `/files/${fileId}`)).expect(403);
    }
    await post('recruiter', docs(s.appId, '/items/passport/verify')).expect(404);
    await get('recruiter', docs(s.appId, `/files/${fileId}`)).expect(404);

    const own = await submitted('recruiter');
    await post('recruiter', docs(own.appId, '/items/passport/verify')).expect(200);
  });
});
