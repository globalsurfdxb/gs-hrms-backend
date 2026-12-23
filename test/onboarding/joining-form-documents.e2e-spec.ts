import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN } from '../app.js';
import { PDF, storedFileExists } from '../files.js';
import { hiringWorld, type Who } from '../hiring/hiring-fixtures.js';
import { future, joinerAnswers } from './onboarding-fixtures.js';

/* The joiner's papers on the joining form (O2 uploads, BR-ONB-025; BR-ONB-022 at submit): the joiner attaches their own
   documents on the link, straight into the case's document slots, and may replace or remove what they gave until they
   submit; a slot HR filled is "received". Its own file so its own app: the upload route allows 20 a minute per IP and
   these tests stay under that. e2e runs share one database, so tests make their own cases. */
describe('Onboarding joining form — the joiner’s papers (BR-ONB-025)', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;

  const base = '/api/onboarding';
  const get = async (who: Who, id: string) => (await w.as[who].get(`${base}/${id}`).expect(200)).body;
  const post = (who: Who, path: string, body?: object) =>
    w.as[who].post(`${base}${path}`).set('Origin', ORIGIN).send(body);
  const makeLink = (who: Who, id: string, dueDate = future(5)) => post(who, `/${id}/joining-form`, { dueDate });
  const tokenOf = (linkUrl: string) => linkUrl.split('/onboarding/form/')[1] as string;
  const complete = joinerAnswers;

  const pub = () => request(app.getHttpServer());
  const open = (token: string) => pub().get('/api/public/joining-form').set('X-Joining-Token', token);
  const submit = (token: string, body: object = {}) =>
    pub().post('/api/public/joining-form/submit').set('Origin', ORIGIN).set('X-Joining-Token', token).send(body);

  const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const attach = (token: string, slot: string, name = 'scan.pdf', bytes = PDF, type = 'application/pdf') =>
    pub()
      .post(`/api/public/joining-form/documents/${slot}`)
      .set('Origin', ORIGIN)
      .set('X-Joining-Token', token)
      .attach('file', bytes, { filename: name, contentType: type });
  const detach = (token: string, slot: string) =>
    pub().delete(`/api/public/joining-form/documents/${slot}`).set('Origin', ORIGIN).set('X-Joining-Token', token);
  /** The one paper the form needs before it is sent (BR-ONB-022). */
  const photo = (token: string) => attach(token, 'passport-photo', 'me.png', PNG, 'image/png').expect(200);
  type Slot = { slot: string; state: string; required: boolean; file: { fileName: string } | null };
  const slotOf = (body: { documents: Slot[] }, slot: string) => body.documents.find((d) => d.slot === slot);

  /** A hand-started Dubai case with a link; returns the case and the token. */
  async function caseWithLink() {
    const c = (await post('hr', '', { locationId: 'Dubai', name: 'Zayd Rahman' }).expect(201)).body;
    const res = (await makeLink('hr', c.id).expect(201)).body;
    return { c: res.onboarding, token: tokenOf(res.linkUrl) };
  }

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });

  afterAll(async () => {
    await app.close();
  });

  type CaseSlot = { slot: string; uploaded: boolean; file: { fileName: string; fromJoiner: boolean } | null };
  const caseSlot = async (id: string, slot: string) =>
    ((await get('hr', id)).documents.slots as CaseSlot[]).find((s) => s.slot === slot);
  const linked = (onboardingId: string, slot: string) =>
    w.prisma.onboardingDocument.findUnique({
      where: { onboardingId_slot: { onboardingId, slot } },
      include: { file: true },
    });
  const hrUpload = (id: string, slot: string, name = 'scan.pdf') =>
    w.as.hr
      .post(`${base}/${id}/documents/${slot}`)
      .set('Origin', ORIGIN)
      .attach('file', PDF, { filename: name, contentType: 'application/pdf' });

  it('the page lists the joiner’s slots; a file goes straight into the case, where HR sees it from the joiner', async () => {
    const { c, token } = await caseWithLink();
    const page = (await open(token).expect(200)).body;
    expect(page.documents.map((d: Slot) => d.slot)).toEqual([
      'passport-front',
      'passport-back',
      'education-certificate',
      'residence-visa',
      'emirates-id',
      'medical-insurance',
      'passport-photo',
      'casual-photo-1',
      'casual-photo-2',
    ]);
    expect(page.documents.every((d: Slot) => d.state === 'EMPTY' && d.file === null)).toBe(true);
    expect(page.documents.filter((d: Slot) => d.required).map((d: Slot) => d.slot)).toEqual(['passport-photo']);

    const res = (await attach(token, 'passport-front', 'passport.pdf').expect(200)).body;
    expect(slotOf(res, 'passport-front')).toMatchObject({
      state: 'UPLOADED',
      file: { fileName: 'passport.pdf', contentType: 'application/pdf', sizeBytes: PDF.byteLength },
    });
    const doc = (await linked(c.id, 'passport-front'))!;
    expect(doc.file).toMatchObject({ purpose: 'ONBOARDING_DOCUMENT', uploadedById: null, ownerEmployeeId: null });
    expect(storedFileExists(doc.file.storageKey)).toBe(true);

    // HR sees it at once, from the joiner, and can open it; the joining form counts as saved.
    expect(await caseSlot(c.id, 'passport-front')).toMatchObject({
      uploaded: true,
      file: { fileName: 'passport.pdf', fromJoiner: true },
    });
    const seen = await get('hr', c.id);
    expect(seen.history.at(-1)).toMatchObject({ action: 'document_added', by: 'Joiner (joining form)' });
    expect(seen.joiningForm.savedAt).toEqual(expect.any(String));
    const file = await w.as.hr.get(`${base}/${c.id}/documents/passport-front`).responseType('blob').expect(200);
    expect(Buffer.compare(file.body as Buffer, PDF)).toBe(0);

    // Audited with the IP — the slot and file id, never the file's name.
    const audit = await w.prisma.auditLog.findFirstOrThrow({
      where: { entityId: c.id, action: 'onboarding.document_added' },
    });
    expect(audit).toMatchObject({
      actorId: null,
      actorLabel: 'Joiner (joining form)',
      after: { slot: 'passport-front', fileId: doc.fileId, from: 'joining_form' },
    });
    expect(audit.ip).toBeTruthy();
    const uploaded = await w.prisma.auditLog.findFirstOrThrow({
      where: { entityId: doc.fileId, action: 'file.uploaded' },
    });
    expect(uploaded).toMatchObject({ actorLabel: 'Joiner (joining form)' });
    for (const a of [audit, uploaded]) expect(JSON.stringify([a.before, a.after])).not.toContain('passport.pdf');
  });

  it('the joiner replaces or removes their own file; the old one goes with its bytes', async () => {
    const { c, token } = await caseWithLink();
    await photo(token);
    const first = (await linked(c.id, 'passport-photo'))!;
    const res = (await attach(token, 'passport-photo', 'better.png', PNG, 'image/png').expect(200)).body;
    expect(slotOf(res, 'passport-photo')).toMatchObject({ state: 'UPLOADED', file: { fileName: 'better.png' } });
    expect(storedFileExists(first.file.storageKey)).toBe(false);
    expect(await w.prisma.storedFile.findUnique({ where: { id: first.fileId } })).toBeNull();

    const removed = (await detach(token, 'passport-photo').expect(200)).body;
    expect(slotOf(removed, 'passport-photo')).toMatchObject({ state: 'EMPTY', file: null });
    expect(await linked(c.id, 'passport-photo')).toBeNull();
    expect((await detach(token, 'passport-photo').expect(404)).body.code).toBe('document.not_found');
    const actions = (await get('hr', c.id)).history.map((e: { action: string }) => e.action);
    expect(actions.filter((a: string) => a === 'document_added')).toHaveLength(2);
    expect(actions.filter((a: string) => a === 'document_removed')).toHaveLength(2);
  });

  it('a slot the HR team filled is received: no details, and the joiner cannot change it', async () => {
    const { c, token } = await caseWithLink();
    await hrUpload(c.id, 'emirates-id', 'eid-hr.pdf').expect(201);
    const page = (await open(token).expect(200)).body;
    expect(slotOf(page, 'emirates-id')).toMatchObject({ state: 'RECEIVED', file: null });
    expect(JSON.stringify(page)).not.toContain('eid-hr.pdf');
    expect((await attach(token, 'emirates-id').expect(409)).body.code).toBe('joining_form.document_received');
    expect((await detach(token, 'emirates-id').expect(409)).body.code).toBe('joining_form.document_received');
    expect((await caseSlot(c.id, 'emirates-id'))?.file).toMatchObject({ fileName: 'eid-hr.pdf', fromJoiner: false });
    // And HR may remove the joiner's file like any other.
    await photo(token);
    await w.as.hr.delete(`${base}/${c.id}/documents/passport-photo`).set('Origin', ORIGIN).expect(200);
    expect(slotOf((await open(token).expect(200)).body, 'passport-photo')?.state).toBe('EMPTY');
  });

  it('only the joiner’s slots, PDF / PNG / JPG checked by content, photos as pictures', async () => {
    const { c, token } = await caseWithLink();
    for (const slot of ['offer-letter', 'aadhaar-front']) {
      expect((await attach(token, slot).expect(404)).body.code).toBe('document.not_found');
    }
    expect((await attach(token, 'passport-photo').expect(400)).body.code).toBe('onboarding.photo_type');
    const docx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
    const word = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    expect((await attach(token, 'education-certificate', 'cert.docx', docx, word).expect(400)).body.code).toBe(
      'file.type_not_allowed',
    );
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    expect((await attach(token, 'education-certificate', 'cert.pdf', html).expect(400)).body.code).toBe(
      'file.type_not_allowed',
    );
    // Removing needs the HRMS origin too.
    await pub().delete('/api/public/joining-form/documents/passport-photo').set('X-Joining-Token', token).expect(403);
    expect(await w.prisma.onboardingDocument.count({ where: { onboardingId: c.id } })).toBe(0);
  });

  it('an upload on a dead link is refused before the file is read', async () => {
    // A text field where the form allows none: if the multipart body were read first, the parser would refuse it (a
    // 4xx other than 404). The guard answers first.
    const send = (token: string) =>
      pub()
        .post('/api/public/joining-form/documents/passport-photo')
        .set('Origin', ORIGIN)
        .set('X-Joining-Token', token)
        .field('extra', 'x')
        .attach('file', PNG, { filename: 'me.png', contentType: 'image/png' });
    expect((await send(randomBytes(32).toString('base64url')).expect(404)).body.code).toBe('joining_form.invalid');
    const { token } = await caseWithLink();
    const parsed = await send(token);
    expect([200, 404]).not.toContain(parsed.status);
  });

  it('submit needs the photo and both pages of the passport (BR-ONB-022); then the papers are closed', async () => {
    const { c, token } = await caseWithLink();
    await attach(token, 'passport-front').expect(200);
    const res = await submit(token, complete(randomBytes(4).toString('hex'))).expect(400);
    expect(res.body.details.problems.map((p: { field: string }) => p.field)).toEqual([
      'documents.passport',
      'documents.passport-photo',
    ]);
    await attach(token, 'passport-back').expect(200);
    await photo(token);
    await submit(token).expect(204);
    expect((await attach(token, 'casual-photo-1', 'me.png', PNG, 'image/png').expect(409)).body.code).toBe(
      'joining_form.submitted',
    );
    expect((await detach(token, 'passport-photo').expect(409)).body.code).toBe('joining_form.submitted');
    // The files stay in the case for HR.
    expect(await w.prisma.onboardingDocument.count({ where: { onboardingId: c.id } })).toBe(3);
  });

  it('India: Aadhaar, PAN and the bank statement too, and both sides of the Aadhaar card or neither', async () => {
    const c = (await post('hr', '', { locationId: 'Kochi', name: 'Anil Kumar' }).expect(201)).body;
    const token = tokenOf((await makeLink('hr', c.id).expect(201)).body.linkUrl);
    const page = (await open(token).expect(200)).body;
    expect(page.documents.map((d: Slot) => d.slot)).toEqual(
      expect.arrayContaining(['aadhaar-front', 'aadhaar-back', 'pan-card', 'bank-statement', 'insurance']),
    );
    expect(page.documents.map((d: Slot) => d.slot)).not.toContain('emirates-id');
    await attach(token, 'aadhaar-front').expect(200);
    const res = await submit(token).expect(400);
    expect(res.body.details.problems.map((p: { field: string }) => p.field)).toEqual(
      expect.arrayContaining(['documents.aadhaar', 'documents.passport-photo']),
    );
  });

  it('discarding the case deletes the joiner’s files and their bytes', async () => {
    const { c, token } = await caseWithLink();
    await photo(token);
    const doc = (await linked(c.id, 'passport-photo'))!;
    await w.as.hr
      .delete(`${base}/${c.id}?updatedAt=${encodeURIComponent(c.updatedAt)}`)
      .set('Origin', ORIGIN)
      .expect(204);
    expect(storedFileExists(doc.file.storageKey)).toBe(false);
    expect(await w.prisma.storedFile.findUnique({ where: { id: doc.fileId } })).toBeNull();
  });
});
