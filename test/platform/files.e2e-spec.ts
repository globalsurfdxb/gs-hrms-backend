import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { createTestApp, ORIGIN, PERSONA, signInAs } from '../app.js';
import { PDF, removeStoredFile, storedFileExists } from '../files.js';

/* core/files on the local disk store (Dropbox in hosted environments): /api/files stores, lists, streams and deletes
   employee files within the caller's data scope, audited, and never serves a module's files. Everything the test
   stores is removed at the end. */
describe('Files', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const as = {} as Record<keyof typeof PERSONA, Awaited<ReturnType<typeof signInAs>>>;
  const ids = { employee: '', superAdmin: '' };
  const created: string[] = [];
  const startedAt = new Date();

  const upload = (who: keyof typeof PERSONA, name: string, bytes: Buffer, type: string, owner?: string) => {
    const req = as[who].post('/api/files').set('Origin', ORIGIN);
    if (owner) void req.field('ownerEmployeeId', owner);
    return req.attach('file', bytes, { filename: name, contentType: type });
  };
  const keyOf = async (id: string) => (await prisma.storedFile.findUniqueOrThrow({ where: { id } })).storageKey;
  const audit = async (action: string, entityId: string) => {
    const res = await as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200);
    return (res.body as { items: { after?: Record<string, unknown> }[] }).items;
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    for (const [k, code] of Object.entries(PERSONA)) as[k as keyof typeof PERSONA] = await signInAs(app, code);
    ids.employee = (await as.hr.get(`/api/employees/${PERSONA.employee}`).expect(200)).body.id;
    ids.superAdmin = (await as.hr.get(`/api/employees/${PERSONA.superAdmin}`).expect(200)).body.id;
  });
  afterAll(async () => {
    // Also files a failed assertion left untracked: this run's uploads to the local store.
    const stray = await prisma.storedFile.findMany({
      where: { createdAt: { gte: startedAt }, provider: 'LOCAL' },
      select: { id: true },
    });
    created.push(...stray.map((f) => f.id));
    const rows = await prisma.storedFile.findMany({ where: { id: { in: created } } });
    for (const row of rows) await removeStoredFile(row.storageKey);
    await prisma.storedFile.deleteMany({ where: { id: { in: created } } });
    await app.close();
  });

  it('stores a file privately and streams it back as an attachment, audited', async () => {
    const res = await upload('employee', 'Passport.pdf', PDF, 'application/pdf').expect(201);
    created.push(res.body.id);
    expect(res.body).toMatchObject({
      ownerEmployeeId: ids.employee,
      fileName: 'Passport.pdf',
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    expect(Object.keys(res.body).sort()).toEqual(
      ['contentType', 'fileName', 'id', 'ownerEmployeeId', 'sizeBytes', 'uploadedAt'].sort(),
    );
    expect(storedFileExists(await keyOf(res.body.id))).toBe(true);
    expect((await audit('file.uploaded', res.body.id))[0]?.after).toEqual({
      purpose: 'EMPLOYEE_FILE',
      ownerEmployeeId: ids.employee,
      sizeBytes: PDF.byteLength,
      contentType: 'application/pdf',
    });

    const listed = await as.employee.get('/api/files').expect(200);
    expect(listed.body.map((f: { id: string }) => f.id)).toContain(res.body.id);

    const file = await as.employee.get(`/api/files/${res.body.id}/download`).responseType('blob').expect(200);
    expect(Buffer.compare(file.body as Buffer, PDF)).toBe(0);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['content-disposition']).toBe("attachment; filename*=UTF-8''Passport.pdf");
    expect(file.headers['cache-control']).toBe('private, no-store');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(await audit('file.downloaded', res.body.id)).toHaveLength(1);
  });

  it('refuses a missing, mislabelled or disguised file', async () => {
    expect((await as.employee.post('/api/files').set('Origin', ORIGIN).expect(400)).body.code).toBe('file.required');
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    expect((await upload('employee', 'cv.pdf', html, 'application/pdf').expect(400)).body.code).toBe(
      'file.type_not_allowed',
    );
    expect((await upload('employee', 'cv.html', html, 'text/html').expect(400)).body.code).toBe(
      'file.type_not_allowed',
    );
  });

  it("keeps to the caller's data scope; anyone else's file is 404", async () => {
    const res = await upload('superAdmin', 'contract.pdf', PDF, 'application/pdf').expect(201);
    created.push(res.body.id);

    await as.employee.get(`/api/files/${res.body.id}/download`).expect(404);
    await as.employee.get(`/api/files?ownerEmployeeId=${ids.superAdmin}`).expect(404);
    await as.employee.delete(`/api/files/${res.body.id}`).set('Origin', ORIGIN).expect(404);
    await upload('employee', 'note.pdf', PDF, 'application/pdf', ids.superAdmin).expect(404);

    // Team Directory → Edit: the team lead works with a direct report's files, not with anyone else's.
    const team = await as.teamLead.get(`/api/files?ownerEmployeeId=${ids.employee}`).expect(200);
    expect(team.body.length).toBeGreaterThan(0);
    const byLead = await upload('teamLead', 'note.pdf', PDF, 'application/pdf', ids.employee).expect(201);
    created.push(byLead.body.id);
    await upload('teamLead', 'note.pdf', PDF, 'application/pdf', ids.superAdmin).expect(404);
    await as.teamLead.get(`/api/files/${res.body.id}/download`).expect(404);
    // Directory → Edit (HR): anyone's.
    const byHr = await upload('hr', 'Offer letter.pdf', PDF, 'application/pdf', ids.employee).expect(201);
    created.push(byHr.body.id);
    expect(byHr.body.ownerEmployeeId).toBe(ids.employee);
  });

  it("never serves a module's file (an onboarding document) through /api/files", async () => {
    const row = await prisma.storedFile.create({
      data: {
        provider: 'LOCAL',
        storageKey: randomUUID(),
        purpose: 'ONBOARDING_DOCUMENT',
        ownerEmployeeId: ids.employee,
        uploadedById: ids.superAdmin,
        originalName: 'Aadhaar.pdf',
        contentType: 'application/pdf',
        sizeBytes: PDF.byteLength,
      },
    });
    created.push(row.id);

    const listed = await as.employee.get('/api/files').expect(200);
    expect(listed.body.map((f: { id: string }) => f.id)).not.toContain(row.id);
    await as.employee.get(`/api/files/${row.id}/download`).expect(404);
    await as.superAdmin.get(`/api/files/${row.id}/download`).expect(404);
    await as.superAdmin.delete(`/api/files/${row.id}`).set('Origin', ORIGIN).expect(404);
  });

  it('keeps an employee file tied to its employee (database check)', async () => {
    await expect(
      prisma.storedFile.create({
        data: {
          provider: 'LOCAL',
          storageKey: randomUUID(),
          purpose: 'EMPLOYEE_FILE',
          uploadedById: ids.superAdmin,
          originalName: 'orphan.pdf',
          contentType: 'application/pdf',
          sizeBytes: 1,
        },
      }),
    ).rejects.toThrow(/stored_files_employee_file_owner_check/);
  });

  it('deletes the file and its bytes, audited; deleting again is 404', async () => {
    const res = await upload(
      'employee',
      'old.png',
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]),
      'image/png',
    ).expect(201);
    created.push(res.body.id);
    const key = await keyOf(res.body.id);

    await as.employee.delete(`/api/files/${res.body.id}`).set('Origin', ORIGIN).expect(204);
    expect(storedFileExists(key)).toBe(false);
    expect(await prisma.storedFile.findUnique({ where: { id: res.body.id } })).toBeNull();
    expect(await audit('file.deleted', res.body.id)).toHaveLength(1);
    await as.employee.delete(`/api/files/${res.body.id}`).set('Origin', ORIGIN).expect(404);
  });
});
