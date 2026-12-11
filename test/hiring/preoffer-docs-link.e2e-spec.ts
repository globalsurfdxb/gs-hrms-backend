import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN } from '../app.js';
import { PDF, removeStoredFile, storedFileExists } from '../files.js';
import { hiringWorld } from './hiring-fixtures.js';

/* The candidate's pre-offer documents link (hiring step 5a-ii PR 1, BR-HIR-023, 024, 026; Q18 decided 2026-12-10).
   Public routes are called with no session. Per-IP limits: uploads and removals 20 a minute each, submit and decline
   10, so this spec stays under them. Every file it stores is removed at the end. */
describe('Pre-offer documents link (candidate, public) API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const startedAt = new Date();

  const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const DOCX = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  const hr = (path: string) => w.as.hr.get(`/api/hiring${path}`);
  const hrPost = (path: string, body?: object) => w.send('hr', 'post', path, body);
  const pub = () => request(app.getHttpServer());
  const open = (token: string) => pub().get('/api/public/documents').set('X-Docs-Token', token);
  const draft = (token: string, body: object) =>
    pub().put('/api/public/documents/draft').set('Origin', ORIGIN).set('X-Docs-Token', token).send(body);
  const upload = (token: string, itemKey: string, bytes = PDF, filename = 'scan.pdf', type = 'application/pdf') =>
    pub()
      .post('/api/public/documents/files')
      .set('Origin', ORIGIN)
      .set('X-Docs-Token', token)
      .field('itemKey', itemKey)
      .attach('file', bytes, { filename, contentType: type });
  const remove = (token: string, fileId: string) =>
    pub().delete(`/api/public/documents/files/${fileId}`).set('Origin', ORIGIN).set('X-Docs-Token', token);
  const act = (token: string, what: 'submit' | 'decline', body: object = {}) =>
    pub().post(`/api/public/documents/${what}`).set('Origin', ORIGIN).set('X-Docs-Token', token).send(body);
  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items as {
      ip?: string;
      actor?: { id: string | null; label: string };
      after?: Record<string, unknown>;
    }[];
  const tokenOf = (linkUrl: string) => linkUrl.split('/offer/documents/')[1] as string;
  type Item = { key: string; status: string; note: string | null; files: { id: string; name: string }[] };
  const itemOf = (body: { items: Item[] }, key: string) => body.items.find((i) => i.key === key)!;

  /** A Dubai candidate at the Offer stage whose documents were just requested, with the link's token. */
  async function asked() {
    const job = await w.job();
    const c = (await hrPost('/candidates', w.candidate({ jobId: job.id })).expect(201)).body;
    const appId = c.applications[0].id as string;
    await hrPost(`/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
    const res = (await hrPost(`/applications/${appId}/documents`, {}).expect(200)).body;
    return { appId, requestId: res.request.id as string, token: tokenOf(res.linkUrl), res };
  }

  /** Everything a UAE candidate needs to submit: the four required items and a referral. */
  async function complete(token: string) {
    await draft(token, {
      willing: true,
      referralName: 'Meera Nair',
      referralDesignation: 'HR Manager',
      referralPhone: '+971 50 123 4567',
    }).expect(200);
    for (const key of ['passport', 'education', 'experience', 'payslips']) await upload(token, key).expect(200);
  }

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

  it('request shows the link once (only its hash is kept); asking again replaces it', async () => {
    const a = await asked();
    expect(a.res.linkUrl).toMatch(new RegExp(`^${ORIGIN}/offer/documents/[A-Za-z0-9_-]{43}$`));
    expect(a.res.request).toMatchObject({ linkActive: true, openedAt: null, willing: false, declined: null });
    expect((await hr(`/applications/${a.appId}/documents`).expect(200)).body.linkUrl).toBeNull();
    const row = await w.prisma.docRequest.findUniqueOrThrow({ where: { id: a.requestId } });
    expect(row.linkTokenHash).toHaveLength(43);
    expect(row.linkTokenHash).not.toBe(a.token);

    const again = (await hrPost(`/applications/${a.appId}/documents`, {}).expect(200)).body;
    const newToken = tokenOf(again.linkUrl);
    expect(newToken).not.toBe(a.token);
    expect((await open(a.token).expect(404)).body.code).toBe('docs_link.invalid');
    await open(newToken).expect(200);
  });

  it('every invalid link is the same 404 — missing, malformed or unknown', async () => {
    const missing = await pub().get('/api/public/documents').expect(404);
    const malformed = await open('not-a-token').expect(404);
    const unknown = await open('A'.repeat(43)).expect(404);
    for (const r of [missing, malformed, unknown]) expect(r.body.code).toBe('docs_link.invalid');
    expect(malformed.body.message).toBe(unknown.body.message);
  });

  it('security check M1: an upload on an invalid link is refused before the file is read', async () => {
    // Two text fields where the form allows one: if the multipart body were read first, the parser would refuse it
    // (a 4xx other than 404). The guard answers first.
    const send = (token: string) =>
      pub()
        .post('/api/public/documents/files')
        .set('Origin', ORIGIN)
        .set('X-Docs-Token', token)
        .field('itemKey', 'passport')
        .field('extra', 'x')
        .attach('file', PDF, { filename: 'scan.pdf', contentType: 'application/pdf' });
    const res = await send('A'.repeat(43)).expect(404);
    expect(res.body.code).toBe('docs_link.invalid');
    // With a working link the same body reaches the parser and is refused there.
    const a = await asked();
    const parsed = await send(a.token);
    expect(parsed.status).not.toBe(200);
    expect(parsed.status).not.toBe(404);
  });

  it('opens with the checklist only (no HR names, no stage); the first open marks it OPENED, every open audited', async () => {
    const a = await asked();
    const page = (await open(a.token).expect(200)).body;
    expect(Object.keys(page).sort()).toEqual(
      [
        'canEdit',
        'company',
        'dueDate',
        'linkLastDay',
        'firstName',
        'items',
        'jobTitle',
        'limits',
        'location',
        'referral',
        'status',
        'submittedAt',
        'willing',
      ].sort(),
    );
    expect(page).toMatchObject({ status: 'OPENED', canEdit: true, willing: false });
    expect(page.items.map((i: Item) => i.key)).toEqual([
      'passport',
      'education',
      'experience',
      'payslips',
      'visa',
      'resignation',
    ]);
    expect(page.limits).toEqual({
      filesPerItem: 5,
      fileBytes: 10 * 1024 * 1024,
      types: ['.pdf', '.png', '.jpg', '.jpeg'],
    });
    await open(a.token).expect(200);
    const views = await audit('doc_request.link_viewed', a.requestId);
    expect(views).toHaveLength(2);
    expect(views[0]).toMatchObject({ actor: { id: null, label: 'Candidate (documents link)' } });
    expect(views[0]!.ip).toBeTruthy();
    expect((await hr(`/applications/${a.appId}/documents`).expect(200)).body.request.openedAt).not.toBeNull();
  });

  it('saves answers; one phone rule; audited by field name, never the values', async () => {
    const a = await asked();
    const saved = (
      await draft(a.token, { willing: true, referralName: ' Meera Nair ', referralPhone: '+971 (50) 123-4567' }).expect(
        200,
      )
    ).body;
    expect(saved).toMatchObject({
      willing: true,
      referral: { name: 'Meera Nair', designation: null, phone: '+971501234567' },
    });
    expect((await draft(a.token, { referralPhone: '12345' }).expect(400)).body.code).toBe('docs_link.phone_invalid');
    await draft(a.token, { referralName: 'x'.repeat(121) }).expect(400);
    await draft(a.token, { willing: true, isAdmin: true }).expect(400);
    const cleared = (await draft(a.token, { referralName: null }).expect(200)).body;
    expect(cleared.referral.name).toBeNull();
    const rows = await audit('doc_request.draft_saved', a.requestId);
    expect(JSON.stringify(rows)).not.toContain('Meera');
    expect(JSON.stringify(rows)).not.toContain('4567');
  });

  it('writes need the HRMS origin', async () => {
    const a = await asked();
    await pub().put('/api/public/documents/draft').set('X-Docs-Token', a.token).send({ willing: true }).expect(403);
  });

  it('Q18: attaches PDF / PNG / JPG checked by content, at most five per item; removes; files are PREOFFER_DOCUMENT', async () => {
    const a = await asked();
    const one = (await upload(a.token, 'payslips').expect(200)).body;
    expect(itemOf(one, 'payslips')).toMatchObject({ status: 'RECEIVED', files: [{ name: 'scan.pdf' }] });
    const fileId = itemOf(one, 'payslips').files[0]!.id;
    const stored = await w.prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } });
    expect(stored).toMatchObject({ purpose: 'PREOFFER_DOCUMENT', uploadedById: null, ownerEmployeeId: null });
    expect(storedFileExists(stored.storageKey)).toBe(true);
    const added = await audit('file.uploaded', fileId);
    expect(added[0]).toMatchObject({ actor: { id: null, label: 'Candidate (documents link)' } });

    await upload(a.token, 'payslips', PNG, 'slip.png', 'image/png').expect(200);
    const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    expect((await upload(a.token, 'payslips', DOCX, 'cv.docx', docx).expect(400)).body.code).toBe(
      'file.type_not_allowed',
    );
    expect((await upload(a.token, 'payslips', PNG, 'fake.pdf', 'application/pdf').expect(400)).body.code).toBe(
      'file.type_not_allowed',
    );
    expect((await upload(a.token, 'salary-slips').expect(404)).body.code).toBe('document_item.not_found');
    for (let i = 0; i < 3; i++) await upload(a.token, 'payslips').expect(200);
    expect((await upload(a.token, 'payslips').expect(409)).body.code).toBe('docs_link.too_many_files');

    const fewer = (await remove(a.token, fileId).expect(200)).body;
    expect(itemOf(fewer, 'payslips').files).toHaveLength(4);
    expect(storedFileExists(stored.storageKey)).toBe(false);
    expect(await w.prisma.storedFile.findUnique({ where: { id: fileId } })).toBeNull();
    await remove(a.token, fileId).expect(404);

    // Another candidate's link cannot reach this file.
    const b = await asked();
    expect((await remove(b.token, itemOf(fewer, 'payslips').files[0]!.id).expect(404)).body.code).toBe(
      'document_file.not_found',
    );
  });

  it('BR-HIR-024: submit lists what is missing; once complete it is SUBMITTED and read-only; HR sees it all', async () => {
    const a = await asked();
    const missing = (await act(a.token, 'submit').expect(400)).body;
    expect(missing.code).toBe('docs_link.incomplete');
    expect(missing.details.problems).toContain('Confirm that you are willing to share your documents');
    expect(missing.details.problems).toContain('Passport copy: attach at least one file');

    await complete(a.token);
    const done = (await act(a.token, 'submit').expect(200)).body;
    expect(done).toMatchObject({ status: 'SUBMITTED', canEdit: false });
    expect(done.submittedAt).not.toBeNull();
    expect((await upload(a.token, 'visa').expect(409)).body.code).toBe('docs_link.submitted');
    expect((await draft(a.token, { willing: true }).expect(409)).body.code).toBe('docs_link.submitted');

    const seen = (await hr(`/applications/${a.appId}/documents`).expect(200)).body;
    expect(seen.request).toMatchObject({
      status: 'SUBMITTED',
      willing: true,
      referral: { name: 'Meera Nair', designation: 'HR Manager', phone: '+971501234567', status: 'PENDING' },
    });
    expect(seen.request.items.find((i: Item) => i.key === 'passport').files).toHaveLength(1);
    expect(seen.cleared).toBe(false);
    expect(await audit('doc_request.submitted', a.requestId)).toHaveLength(1);
  });

  it('BR-HIR-026: decline ends the link; the candidate stays; HR reopens with a new link', async () => {
    const a = await asked();
    await act(a.token, 'decline', { reason: 'I have accepted another offer' }).expect(204);
    expect((await open(a.token).expect(404)).body.code).toBe('docs_link.invalid');
    const seen = (await hr(`/applications/${a.appId}/documents`).expect(200)).body;
    expect(seen.request).toMatchObject({
      status: 'DECLINED',
      linkActive: false,
      declined: { reason: 'I have accepted another offer' },
    });
    const app = await w.prisma.application.findUniqueOrThrow({ where: { id: a.appId } });
    expect(app.exit).toBeNull();

    const reopened = (await hrPost(`/applications/${a.appId}/documents/reopen`).expect(200)).body;
    expect(reopened.request).toMatchObject({ status: 'REQUESTED', declined: null, linkActive: true });
    await open(tokenOf(reopened.linkUrl)).expect(200);
  });

  it('L1: the link works for 14 days from issue (never before the send-by day); request again gives a new one', async () => {
    const a = await asked();
    const page = (await open(a.token).expect(200)).body;
    const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;
    const issuedDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
    expect(days(issuedDay, page.linkLastDay)).toBe(14);
    expect(a.res.request).toMatchObject({ linkActive: true, linkExpired: false, linkLastDay: page.linkLastDay });

    // Issued 15 days ago with a send-by day already past: the same "not a valid link" as any other.
    await w.prisma.docRequest.update({
      where: { id: a.requestId },
      data: { linkIssuedAt: new Date(Date.now() - 15 * 86_400_000), dueDate: new Date(Date.now() - 10 * 86_400_000) },
    });
    expect((await open(a.token).expect(404)).body.code).toBe('docs_link.invalid');
    const seen = (await hr(`/applications/${a.appId}/documents`).expect(200)).body.request;
    expect(seen).toMatchObject({ linkActive: false, linkExpired: true });

    const again = (await hrPost(`/applications/${a.appId}/documents`, {}).expect(200)).body;
    expect(again.request).toMatchObject({ linkActive: true, linkExpired: false });
    await open(tokenOf(again.linkUrl)).expect(200);
  });

  it('the link dies when the check is waived or the candidate leaves the pipeline', async () => {
    const a = await asked();
    await hrPost(`/applications/${a.appId}/documents/waive`, { reason: 'Internal move' }).expect(200);
    await open(a.token).expect(404);

    const b = await asked();
    await open(b.token).expect(200);
    await hrPost(`/applications/${b.appId}/exit`, { exit: 'WITHDRAWN', reason: 'Took another offer' }).expect(200);
    await open(b.token).expect(404);
  });
});
