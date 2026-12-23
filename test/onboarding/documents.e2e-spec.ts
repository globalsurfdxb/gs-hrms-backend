import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN } from '../app.js';
import { PDF, removeStoredFile, storedFileExists } from '../files.js';
import { hiringWorld, type Who } from '../hiring/hiring-fixtures.js';
import { completeUaeDraft } from './onboarding-fixtures.js';

/* Onboarding documents O3 (spec onboarding-offboarding.md §3 / §9, decided 2026-12-08): one file per slot of the
   location's list, stored through core/files (the local disk store in tests), streamed back, audited; identity and pay
   documents need Identity & bank or Salary; required documents are a warning only (D10); submit hands the files to
   the employee; a discard deletes them. Every file this suite stores is removed at the end. */
describe('Onboarding documents API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const startedAt = new Date();

  const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const path = (id: string, slot: string) => `/api/onboarding/${id}/documents/${slot}`;
  const up = (who: Who, id: string, slot: string, name = 'scan.pdf', bytes = PDF, type = 'application/pdf') =>
    w.as[who].post(path(id, slot)).set('Origin', ORIGIN).attach('file', bytes, { filename: name, contentType: type });
  const down = (who: Who, id: string, slot: string) => w.as[who].get(path(id, slot)).responseType('blob');
  const del = (who: Who, id: string, slot: string) => w.as[who].delete(path(id, slot)).set('Origin', ORIGIN);
  const get = async (who: Who, id: string) => (await w.as[who].get(`/api/onboarding/${id}`).expect(200)).body;
  const post = (who: Who, p: string, body?: object) =>
    w.as[who].post(`/api/onboarding${p}`).set('Origin', ORIGIN).send(body);
  const patch = (who: Who, id: string, body: object) =>
    w.as[who].patch(`/api/onboarding/${id}`).set('Origin', ORIGIN).send(body);
  const byHand = async (who: Who = 'hr', name = 'Mira Joseph') =>
    (await post(who, '', { locationId: 'Dubai', name }).expect(201)).body;
  type Slot = { slot: string; uploaded: boolean; [field: string]: unknown };
  const slotOf = (body: { slots: Slot[] }, slot: string) => body.slots.find((s) => s.slot === slot)!;
  const linked = (onboardingId: string, slot: string) =>
    w.prisma.onboardingDocument.findUnique({
      where: { onboardingId_slot: { onboardingId, slot } },
      include: { file: true },
    });
  const audit = async (action: string, entityId: string) => {
    const res = await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200);
    return (res.body as { items: { module: string; before?: object; after?: object }[] }).items;
  };
  const storedCount = () => readdirSync(process.env['FILE_LOCAL_DIR']!).length;

  /** A by-hand Dubai case with every step filled in (as HR), ready to submit. */
  async function readyCase() {
    const c = await byHand();
    const draft = await completeUaeDraft(w, randomBytes(4).toString('hex'));
    return (await patch('hr', c.id, { updatedAt: c.updatedAt, step: 10, ...draft }).expect(200)).body;
  }

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });

  afterAll(async () => {
    const files = await w.prisma.storedFile.findMany({
      where: { createdAt: { gte: startedAt }, provider: 'LOCAL', purpose: 'ONBOARDING_DOCUMENT' },
    });
    for (const f of files) await removeStoredFile(f.storageKey);
    await w.prisma.storedFile.deleteMany({ where: { id: { in: files.map((f) => f.id) } } });
    await app.close();
  });

  it('uploads to a slot, shows it with the required count (D10), streams it back, audited', async () => {
    const c = await byHand();
    expect(c.documents.required).toMatchObject({ total: 10, uploaded: 0 });
    expect(c.documents.slots.map((s: { slot: string }) => s.slot)).toContain('emirates-id');

    const res = (await up('hr', c.id, 'nda', 'NDA signed.pdf').expect(201)).body;
    expect(res.required).toMatchObject({ total: 10, uploaded: 1 });
    expect(res.required.missing).not.toContain('Signed NDA');
    expect(slotOf(res, 'nda')).toEqual({
      slot: 'nda',
      document: 'Signed NDA',
      label: 'Signed NDA',
      required: true,
      needs: null,
      imageOnly: false,
      uploaded: true,
      file: {
        fileName: 'NDA signed.pdf',
        contentType: 'application/pdf',
        sizeBytes: PDF.byteLength,
        uploadedAt: expect.any(String),
        fromJoiner: false,
      },
      canDownload: true,
      canChange: true,
    });

    const now = await get('hr', c.id);
    expect(now.updatedAt).toBe(c.updatedAt); // uploads never conflict with the wizard's saves
    expect(slotOf(now.documents, 'nda').uploaded).toBe(true);
    expect(now.history.at(-1)).toMatchObject({ action: 'document_added', note: 'Signed NDA' });

    const doc = (await linked(c.id, 'nda'))!;
    expect(doc.file).toMatchObject({ purpose: 'ONBOARDING_DOCUMENT', ownerEmployeeId: null, provider: 'LOCAL' });
    expect(storedFileExists(doc.file.storageKey)).toBe(true);
    expect((await audit('onboarding.document_added', c.id))[0]?.after).toEqual({ slot: 'nda', fileId: doc.fileId });
    expect((await audit('file.uploaded', doc.fileId))[0]).toMatchObject({
      module: 'Onboarding',
      after: { purpose: 'ONBOARDING_DOCUMENT', ownerEmployeeId: null },
    });

    const file = await down('officeAdmin', c.id, 'nda').expect(200);
    expect(Buffer.compare(file.body as Buffer, PDF)).toBe(0);
    expect(file.headers['content-disposition']).toBe("attachment; filename*=UTF-8''NDA%20signed.pdf");
    expect(file.headers['cache-control']).toBe('private, no-store');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(await audit('file.downloaded', doc.fileId)).toHaveLength(1);

    // Never through /api/files: an onboarding document is served only by these routes.
    await w.as.hr.get(`/api/files/${doc.fileId}/download`).expect(404);
  });

  it('keeps one file per slot and refuses unknown slots, bad files and photos that are not pictures', async () => {
    const c = await byHand();
    await up('hr', c.id, 'nda').expect(201);
    const before = storedCount();
    expect((await up('hr', c.id, 'nda').expect(409)).body.code).toBe('onboarding.document_exists');
    expect(storedCount()).toBe(before); // the refused upload's bytes are gone again

    expect((await up('hr', c.id, 'pan-card').expect(404)).body.code).toBe('document.not_found'); // India only
    expect((await up('hr', c.id, 'nope').expect(404)).body.code).toBe('document.not_found');
    expect((await up('hr', randomUUID(), 'nda').expect(404)).body.code).toBe('onboarding.not_found');
    expect((await post('hr', `/${c.id}/documents/kpi`).expect(400)).body.code).toBe('file.required');
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    expect((await up('hr', c.id, 'kpi', 'kpi.pdf', html).expect(400)).body.code).toBe('file.type_not_allowed');

    expect((await up('hr', c.id, 'passport-photo').expect(400)).body.code).toBe('onboarding.photo_type');
    const photo = (await up('hr', c.id, 'passport-photo', 'me.png', PNG, 'image/png').expect(201)).body;
    expect(slotOf(photo, 'passport-photo')).toMatchObject({ uploaded: true, imageOnly: true });
    expect(photo.required.uploaded).toBe(2);
  });

  it('needs Identity & bank or Salary for those documents; without Onboarding everything is 403', async () => {
    const c = await byHand();
    await up('hr', c.id, 'emirates-id').expect(201);
    await up('hr', c.id, 'offer-letter').expect(201);

    // Office Admin: Onboarding, but neither Identity & bank nor Salary.
    expect((await up('officeAdmin', c.id, 'passport-front').expect(403)).body.code).toBe(
      'onboarding.identity_bank_required',
    );
    expect((await w.as.officeAdmin.get(path(c.id, 'emirates-id')).expect(403)).body.code).toBe(
      'onboarding.identity_bank_required',
    );
    expect((await del('officeAdmin', c.id, 'emirates-id').expect(403)).body.code).toBe(
      'onboarding.identity_bank_required',
    );
    expect((await del('officeAdmin', c.id, 'offer-letter').expect(403)).body.code).toBe('onboarding.salary_required');
    const seen = await get('officeAdmin', c.id);
    expect(slotOf(seen.documents, 'emirates-id')).toMatchObject({
      uploaded: true,
      file: null,
      canDownload: false,
      canChange: false,
    });
    expect(slotOf(seen.documents, 'nda')).toMatchObject({ uploaded: false, canChange: true });
    await up('officeAdmin', c.id, 'nda').expect(201);

    for (const who of ['employee', 'teamLead', 'recruiter'] as Who[]) {
      await up(who, c.id, 'kpi').expect(403);
      await down(who, c.id, 'nda').expect(403);
      await del(who, c.id, 'nda').expect(403);
    }
    expect((await linked(c.id, 'nda'))?.fileId).toBeDefined();
  });

  it('removes a document and its bytes, audited; removing again is 404', async () => {
    const c = await byHand();
    await up('hr', c.id, 'nda').expect(201);
    const doc = (await linked(c.id, 'nda'))!;

    const res = (await del('hr', c.id, 'nda').expect(200)).body;
    expect(slotOf(res, 'nda')).toMatchObject({ uploaded: false, file: null });
    expect(storedFileExists(doc.file.storageKey)).toBe(false);
    expect(await w.prisma.storedFile.findUnique({ where: { id: doc.fileId } })).toBeNull();
    expect(await audit('file.deleted', doc.fileId)).toHaveLength(1);
    expect((await audit('onboarding.document_removed', c.id))[0]?.before).toEqual({ slot: 'nda', fileId: doc.fileId });
    expect((await get('hr', c.id)).history.at(-1)).toMatchObject({ action: 'document_removed' });

    expect((await del('hr', c.id, 'nda').expect(404)).body.code).toBe('document.not_found');
    expect((await w.as.hr.get(path(c.id, 'nda')).expect(404)).body.code).toBe('document.not_found');
  });

  it('keeps the documents a new work location also lists; any other must be removed first', async () => {
    const c = await byHand();
    await up('hr', c.id, 'emirates-id').expect(201);
    await up('hr', c.id, 'nda').expect(201);

    const refused = (await patch('hr', c.id, { updatedAt: c.updatedAt, locationId: 'Kochi' }).expect(409)).body;
    expect(refused).toMatchObject({
      code: 'onboarding.documents_not_in_location',
      details: { slots: ['emirates-id'] },
    });

    await del('hr', c.id, 'emirates-id').expect(200);
    const moved = (await patch('hr', c.id, { updatedAt: c.updatedAt, locationId: 'Kochi' }).expect(200)).body;
    expect(moved.location.template).toBe('INDIA');
    expect(slotOf(moved.documents, 'nda').uploaded).toBe(true);
    expect(moved.documents.required).toMatchObject({ total: 8, uploaded: 1 });
  });

  it('submit hands the files to the new employee; then the case takes no more changes', async () => {
    const c = await readyCase();
    await up('hr', c.id, 'nda').expect(201);
    const doc = (await linked(c.id, 'nda'))!;

    const done = (await post('hr', `/${c.id}/submit`, { updatedAt: c.updatedAt }).expect(200)).body;
    expect(done.status).toBe('PENDING_APPROVAL');
    const file = await w.prisma.storedFile.findUniqueOrThrow({ where: { id: doc.fileId } });
    expect(file.ownerEmployeeId).toBe(done.employeeId);
    expect((await audit('file.owner_assigned', doc.fileId))[0]?.after).toEqual({
      purpose: 'ONBOARDING_DOCUMENT',
      ownerEmployeeId: done.employeeId,
    });
    expect((await audit('onboarding.submitted', c.id))[0]?.after).toMatchObject({ documents: 1 });

    expect((await up('hr', c.id, 'kpi').expect(409)).body.code).toBe('onboarding.not_editable');
    expect((await del('hr', c.id, 'nda').expect(409)).body.code).toBe('onboarding.not_editable');
    expect(slotOf(done.documents, 'nda')).toMatchObject({ canDownload: true, canChange: false });
    await down('hr', c.id, 'nda').expect(200);
  });

  it('BR-ONB-014: whoever changed the documents does not approve; a sent-back case adds files for the employee', async () => {
    const c = await readyCase();
    await up('superAdmin', c.id, 'nda').expect(201);
    const done = (await post('hr', `/${c.id}/submit`, { updatedAt: c.updatedAt }).expect(200)).body;

    const asAdmin = await get('superAdmin', c.id);
    expect(asAdmin.viewer).toMatchObject({ decide: true, approve: false });
    expect((await post('superAdmin', `/${c.id}/approve`, { updatedAt: done.updatedAt }).expect(403)).body.code).toBe(
      'onboarding.own_changes',
    );

    const back = (
      await post('superAdmin', `/${c.id}/send-back`, { updatedAt: done.updatedAt, note: 'Add the photo' }).expect(200)
    ).body;
    expect(back.status).toBe('SENT_BACK');
    await up('hr', c.id, 'passport-photo', 'me.png', PNG, 'image/png').expect(201);
    expect((await linked(c.id, 'passport-photo'))?.file.ownerEmployeeId).toBe(done.employeeId);
  });

  it('discarding a draft deletes its files and their bytes', async () => {
    const c = await byHand();
    await up('hr', c.id, 'nda').expect(201);
    await up('hr', c.id, 'passport-photo', 'me.png', PNG, 'image/png').expect(201);
    const docs = await w.prisma.onboardingDocument.findMany({ where: { onboardingId: c.id }, include: { file: true } });
    expect(docs).toHaveLength(2);

    await w.as.hr
      .delete(`/api/onboarding/${c.id}?updatedAt=${encodeURIComponent(c.updatedAt)}`)
      .set('Origin', ORIGIN)
      .expect(204);

    // JOBS_MODE=inline: the purge job has run by now.
    expect(await w.prisma.onboardingDocument.count({ where: { onboardingId: c.id } })).toBe(0);
    for (const d of docs) {
      expect(storedFileExists(d.file.storageKey)).toBe(false);
      expect(await w.prisma.storedFile.findUnique({ where: { id: d.fileId } })).toBeNull();
      expect(await audit('file.deleted', d.fileId)).toHaveLength(1);
    }
    const gone = await get('hr', c.id);
    expect(gone.history.at(-1)).toMatchObject({ action: 'documents_deleted', by: 'system' });
    expect(gone.documents.slots.every((s: { uploaded: boolean }) => !s.uploaded)).toBe(true);
  });
});
