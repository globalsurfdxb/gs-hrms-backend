import { randomBytes, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN } from '../app.js';
import { PDF, removeStoredFile, storedFileExists } from '../files.js';
import { hiringWorld, type Who } from '../hiring/hiring-fixtures.js';
import { completeUaeDraft, future } from './onboarding-fixtures.js';

/* Reusing the pre-offer documents in onboarding (hiring step 5a-ii PR 4; Q19 and D10 decided 2026-12-10). Verified
   files fill their obvious slot when the case starts from the offer, HR puts the others into a slot, removing or
   discarding only unlinks them, and submit gives every verified file to the new employee. Files are linked, never
   copied. Every file this suite stores is removed at the end. */
describe('Onboarding: pre-offer documents reused', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const startedAt = new Date();

  const hiring = (who: Who, path: string, body?: object) => w.send(who, 'post', path, body);
  const get = (who: Who, path = '') => w.as[who].get(`/api/onboarding${path}`);
  const post = (who: Who, path: string, body?: object) =>
    w.as[who].post(`/api/onboarding${path}`).set('Origin', ORIGIN).send(body);
  const del = (who: Who, path: string) => w.as[who].delete(`/api/onboarding${path}`).set('Origin', ORIGIN);
  const patch = (who: Who, id: string, body: object) =>
    w.as[who].patch(`/api/onboarding/${id}`).set('Origin', ORIGIN).send(body);
  const candidate = (method: 'put' | 'post', path: string, token: string) =>
    request(app.getHttpServer())
      [method](`/api/public/documents${path}`)
      .set('Origin', ORIGIN)
      .set('X-Docs-Token', token);

  type PreFile = { fileId: string; usedIn: string | null; canUse: boolean };
  type PreItem = { key: string; verified: boolean; files: PreFile[] };
  const item = (c: { documents: { preOffer: { items: PreItem[] } } }, key: string) =>
    c.documents.preOffer.items.find((i) => i.key === key)!;
  const slot = (c: { documents: { slots: { slot: string; uploaded: boolean }[] } }, key: string) =>
    c.documents.slots.find((s) => s.slot === key)!;

  /** A file row on an item without the API (no bytes). */
  async function attachDirect(requestId: string, itemKey: string, status?: 'RECEIVED') {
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
    if (status) {
      await w.prisma.docItem.update({ where: { requestId_key: { requestId, key: itemKey } }, data: { status } });
    }
    return file.id;
  }

  /** An accepted Dubai offer whose documents were collected and verified: the passport uploaded through the link,
      two education files, experience and payslips; resignation attached but left unverified (it was optional and
      the request was then waived — so one file is not verified). Plus a referral. */
  async function verifiedOffer() {
    const job = await w.job(true);
    const c = (await hiring('hr', '/candidates', w.candidate({ jobId: job.id })).expect(201)).body;
    const appId = c.applications[0].id as string;
    await hiring('hr', `/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
    const asked = (await hiring('hr', `/applications/${appId}/documents`, {}).expect(200)).body;
    const requestId = asked.request.id as string;
    const token = asked.linkUrl.split('/offer/documents/')[1] as string;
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
    const education = [
      await attachDirect(requestId, 'education', 'RECEIVED'),
      await attachDirect(requestId, 'education', 'RECEIVED'),
    ];
    await attachDirect(requestId, 'experience', 'RECEIVED');
    const payslips = await attachDirect(requestId, 'payslips', 'RECEIVED');
    await candidate('post', '/submit', token).expect(200);
    for (const key of ['passport', 'education', 'experience', 'payslips']) {
      await hiring('hr', `/applications/${appId}/documents/items/${key}/verify`).expect(200);
    }
    await hiring('hr', `/applications/${appId}/documents/referral/verify`).expect(200);
    await hiring('hr', `/applications/${appId}/documents/review/complete`).expect(200);
    // Not verified: a file on an item HR never decided (straight into the database, after the review).
    const resignation = await attachDirect(requestId, 'resignation');

    const offer = (
      await hiring('hr', `/applications/${appId}/offer`, {
        lines: [{ label: 'Basic', amount: '9000' }],
        joiningDate: future(20),
        probationMonths: 6,
        expiryDate: future(10),
      }).expect(201)
    ).body;
    await hiring('hr', `/offers/${offer.id}/letter`).expect(200);
    await hiring('hr', `/offers/${offer.id}/send`).expect(200);
    await hiring('hr', `/offers/${offer.id}/response`, { decision: 'ACCEPTED' }).expect(200);
    return { offerId: offer.id as string, requestId, education, payslips, resignation };
  }

  // Each test builds an accepted offer with verified documents through the API (about 4 s each).
  vi.setConfig({ testTimeout: 30_000 });

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });

  afterAll(async () => {
    const files = await w.prisma.storedFile.findMany({
      where: { createdAt: { gte: startedAt }, provider: 'LOCAL', purpose: 'PREOFFER_DOCUMENT' },
    });
    for (const f of files) await removeStoredFile(f.storageKey);
    await app.close();
  });

  it('Q19: starting from the offer fills the obvious slots and lists the rest with the referral', async () => {
    const o = await verifiedOffer();
    const c = (await post('hr', '', { offerId: o.offerId }).expect(201)).body;
    expect(slot(c, 'passport-front').uploaded).toBe(true);
    expect(slot(c, 'education-certificate').uploaded).toBe(false); // two files: HR picks
    expect(item(c, 'passport').files[0]).toMatchObject({ usedIn: 'passport-front', canUse: false });
    expect(item(c, 'education').files.map((f) => f.canUse)).toEqual([true, true]);
    expect(item(c, 'resignation')).toMatchObject({ verified: false, files: [{ canUse: false }] });
    expect(c.documents.preOffer.referral).toMatchObject({ name: 'Meera Nair', verified: true });
    expect(c.history.map((h: { action: string }) => h.action)).toContain('documents_reused');

    // Linked, not copied: the same stored file, downloaded through the onboarding route (bytes from the link upload).
    const res = await get('hr', `/${c.id}/documents/passport-front`).buffer(true).expect(200);
    expect(Buffer.from(res.body as Buffer).equals(PDF)).toBe(true);
    const fileId = item(c, 'passport').files[0]!.fileId;
    expect(await w.prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } })).toMatchObject({
      purpose: 'PREOFFER_DOCUMENT',
    });

    // No Identity & bank → no passport file details, nothing usable there.
    const asEmployee = await get('employee', `/${c.id}`);
    expect(asEmployee.status).toBe(403);
  });

  it('HR uses a verified file for a slot; never an unverified or foreign one, never twice', async () => {
    const o = await verifiedOffer();
    const c = (await post('hr', '', { offerId: o.offerId }).expect(201)).body;
    const used = (
      await post('hr', `/${c.id}/documents/education-certificate/pre-offer`, { fileId: o.education[1] }).expect(201)
    ).body;
    expect(used.slots.find((s: { slot: string }) => s.slot === 'education-certificate').uploaded).toBe(true);
    expect(used.preOffer.items.find((i: PreItem) => i.key === 'education').files[1]).toMatchObject({
      usedIn: 'education-certificate',
    });
    expect(
      (await post('hr', `/${c.id}/documents/kpi/pre-offer`, { fileId: o.education[1] }).expect(409)).body.code,
    ).toBe('onboarding.pre_offer_used');
    expect(
      (await post('hr', `/${c.id}/documents/education-certificate/pre-offer`, { fileId: o.education[0] }).expect(409))
        .body.code,
    ).toBe('onboarding.document_exists');
    expect(
      (await post('hr', `/${c.id}/documents/kpi/pre-offer`, { fileId: o.resignation }).expect(404)).body.code,
    ).toBe('pre_offer_file.not_found');
    const other = await verifiedOffer();
    await post('hr', `/${c.id}/documents/kpi/pre-offer`, { fileId: other.education[0] }).expect(404);
    await post('hr', `/${c.id}/documents/passport-photo/pre-offer`, { fileId: o.education[0] }).expect(400);
    await post('hr', `/${c.id}/documents/nope/pre-offer`, { fileId: o.education[0] }).expect(404);
    // Payslips state pay: never into a slot without Salary (anyone with Onboarding → View could open it there).
    expect((await post('hr', `/${c.id}/documents/kpi/pre-offer`, { fileId: o.payslips }).expect(400)).body.code).toBe(
      'onboarding.pre_offer_slot',
    );
    await post('hr', `/${c.id}/documents/kpi/pre-offer`, { fileId: 'x' }).expect(400);
    await post('employee', `/${c.id}/documents/kpi/pre-offer`, { fileId: o.education[0] }).expect(403);
    await post('recruiter', `/${c.id}/documents/kpi/pre-offer`, { fileId: o.education[0] }).expect(403);
    const by = await w.prisma.auditLog.findFirst({
      where: { entityId: c.id, action: 'onboarding.document_added' },
      orderBy: { at: 'desc' },
    });
    expect(by?.after).toMatchObject({ slot: 'education-certificate', fileId: o.education[1], from: 'pre_offer' });
  });

  it('D10: removing from a slot or discarding only unlinks — hiring keeps the file', async () => {
    const o = await verifiedOffer();
    const c = (await post('hr', '', { offerId: o.offerId }).expect(201)).body;
    const passport = item(c, 'passport').files[0]!.fileId;
    const key = (await w.prisma.storedFile.findUniqueOrThrow({ where: { id: passport } })).storageKey;

    const removed = (await del('hr', `/${c.id}/documents/passport-front`).expect(200)).body;
    expect(removed.slots.find((s: { slot: string }) => s.slot === 'passport-front').uploaded).toBe(false);
    expect(await w.prisma.storedFile.count({ where: { id: passport } })).toBe(1);
    expect(storedFileExists(key)).toBe(true);

    await post('hr', `/${c.id}/documents/passport-front/pre-offer`, { fileId: passport }).expect(201);
    await post('hr', `/${c.id}/documents/education-certificate/pre-offer`, { fileId: o.education[0] }).expect(201);
    const now = (await get('hr', `/${c.id}`).expect(200)).body;
    await w.as.hr
      .delete(`/api/onboarding/${now.id}?updatedAt=${encodeURIComponent(now.updatedAt)}`)
      .set('Origin', ORIGIN)
      .expect(204);
    expect(await w.prisma.onboardingDocument.count({ where: { onboardingId: c.id } })).toBe(0);
    expect(await w.prisma.storedFile.count({ where: { id: { in: [passport, o.education[0]!] } } })).toBe(2);
    expect(storedFileExists(key)).toBe(true);
    const discarded = await w.prisma.auditLog.findFirst({ where: { entityId: c.id, action: 'onboarding.discarded' } });
    expect(discarded?.after).toMatchObject({ preOfferUnlinked: 2 });

    // A new case for the same offer can use them again.
    const again = (await post('hr', '', { offerId: o.offerId }).expect(201)).body;
    expect(slot(again, 'passport-front').uploaded).toBe(true);
  });

  it('submit gives every verified pre-offer file to the new employee, in a slot or not', async () => {
    const o = await verifiedOffer();
    const c = (await post('hr', '', { offerId: o.offerId }).expect(201)).body;
    const draft = await completeUaeDraft(w, randomBytes(4).toString('hex'));
    const ready = (
      await patch('hr', c.id, {
        updatedAt: c.updatedAt,
        ...draft,
        employment: { ...draft.employment, joiningDate: c.employment.joiningDate },
      }).expect(200)
    ).body;
    const s = (await post('hr', `/${c.id}/submit`, { updatedAt: ready.updatedAt }).expect(200)).body;
    const files = await w.prisma.docFile.findMany({ where: { requestId: o.requestId }, select: { file: true } });
    const owner = Object.fromEntries(files.map((f) => [f.file.id, f.file.ownerEmployeeId]));
    expect(owner[item(c, 'passport').files[0]!.fileId]).toBe(s.employee.id);
    expect(owner[o.education[0]!]).toBe(s.employee.id);
    expect(owner[o.payslips]).toBe(s.employee.id);
    expect(owner[o.resignation]).toBeNull(); // not verified
  });
});
