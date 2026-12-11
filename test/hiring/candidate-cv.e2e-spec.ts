import { randomInt } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN } from '../app.js';
import { PDF, removeStoredFile, storedFileExists } from '../files.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* A candidate's CV (hiring step 7, BR-HIR-053, decided 2026-12-10): one current CV per candidate, PDF or DOCX only,
   stored through core/files (the local disk store in tests), streamed back and audited; a new one replaces the old
   file; Candidates → Edit to change, → View to download, scoped like the candidate (BR-HIR-022); panelists download
   it through /me/candidates/:id/cv (BR-HIR-049). Every file this suite stores is removed at the end. */
describe('Candidate CV API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const startedAt = new Date();
  const day = new Date(Date.now() + randomInt(200, 2000) * 86_400_000).toISOString().slice(0, 10);

  const DOCX = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
  const DOC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]);
  const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const cvPath = (id: string) => `/api/hiring/candidates/${id}/cv`;
  const up = (who: Who, id: string, name = 'Priya Nair CV.pdf', bytes = PDF, type = 'application/pdf') =>
    w.as[who].post(cvPath(id)).set('Origin', ORIGIN).attach('file', bytes, { filename: name, contentType: type });
  const down = (who: Who, id: string) => w.as[who].get(cvPath(id)).responseType('blob');
  const del = (who: Who, id: string) => w.as[who].delete(cvPath(id)).set('Origin', ORIGIN);
  const cvRow = async (id: string) =>
    await w.prisma.candidate.findUniqueOrThrow({ where: { id }, select: { cvFile: true, cvName: true } });
  const audit = async (action: string, entityId: string) => {
    const res = await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200);
    return (res.body as { items: { module: string; before?: object; after?: object }[] }).items;
  };

  async function onNewJob(recruiter: Who = 'taManager') {
    const job = await w.job(true, recruiter);
    const c = (await w.send('hr', 'post', '/candidates', w.candidate({ jobId: job.id })).expect(201)).body;
    return { job, candidate: c, appId: c.applications[0].id as string };
  }

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });

  afterAll(async () => {
    const files = await w.prisma.storedFile.findMany({
      where: { createdAt: { gte: startedAt }, provider: 'LOCAL', purpose: 'CANDIDATE_CV' },
    });
    await w.prisma.candidate.updateMany({
      where: { cvFileId: { in: files.map((f) => f.id) } },
      data: { cvFileId: null },
    });
    for (const f of files) await removeStoredFile(f.storageKey);
    await w.prisma.storedFile.deleteMany({ where: { id: { in: files.map((f) => f.id) } } });
    await app.close();
  });

  it('uploads a CV, shows it on the candidate, streams it back and audits without the name', async () => {
    const { candidate } = await onNewJob();
    expect(candidate).toMatchObject({ cvName: null, cv: null });

    const res = (await up('hr', candidate.id).expect(200)).body;
    expect(res.cvName).toBe('Priya Nair CV.pdf');
    expect(res.cv).toEqual({
      fileName: 'Priya Nair CV.pdf',
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
      uploadedAt: expect.any(String),
    });
    const row = await cvRow(candidate.id);
    expect(row.cvFile).toMatchObject({ purpose: 'CANDIDATE_CV', ownerEmployeeId: null, uploadedById: w.id.hr });
    expect(storedFileExists(row.cvFile!.storageKey)).toBe(true);

    await down('recruiter', candidate.id).expect(404); // not their job (BR-HIR-022)
    const got = await down('taManager', candidate.id).expect(200);
    expect(got.headers['content-type']).toBe('application/pdf');
    expect(got.headers['content-disposition']).toBe("attachment; filename*=UTF-8''Priya%20Nair%20CV.pdf");
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(got.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.from(got.body as Buffer).equals(PDF)).toBe(true);

    const [uploaded] = await audit('candidate.cv_uploaded', candidate.id);
    expect(uploaded).toMatchObject({ module: 'Hiring', after: { fileId: row.cvFile!.id, sizeBytes: PDF.byteLength } });
    expect(JSON.stringify(uploaded)).not.toContain('Priya Nair CV');
    expect(await audit('file.downloaded', row.cvFile!.id)).toHaveLength(1);
  });

  it('replaces the CV: the old file is deleted, the name follows the new one; DOCX is accepted', async () => {
    const { candidate } = await onNewJob();
    await up('hr', candidate.id).expect(200);
    const first = (await cvRow(candidate.id)).cvFile!;

    const res = (await up('taManager', candidate.id, 'priya-2026.docx', DOCX, DOCX_TYPE).expect(200)).body;
    expect(res).toMatchObject({ cvName: 'priya-2026.docx', cv: { contentType: DOCX_TYPE } });
    const second = (await cvRow(candidate.id)).cvFile!;
    expect(second.id).not.toBe(first.id);
    expect(await w.prisma.storedFile.findUnique({ where: { id: first.id } })).toBeNull();
    expect(storedFileExists(first.storageKey)).toBe(false);
    const [replaced] = await audit('candidate.cv_uploaded', candidate.id);
    expect(replaced).toMatchObject({ before: { fileId: first.id }, after: { fileId: second.id } });
  });

  it('refuses legacy .doc and anything whose content is not a PDF or DOCX; keeps the CV it has', async () => {
    const { candidate } = await onNewJob();
    await up('hr', candidate.id).expect(200);
    const before = (await cvRow(candidate.id)).cvFile!;

    const doc = await up('hr', candidate.id, 'old.doc', DOC, 'application/msword').expect(400);
    expect(doc.body).toMatchObject({
      code: 'file.type_not_allowed',
      message: 'Only valid PDF and DOCX files are allowed',
    });
    await up('hr', candidate.id, 'fake.pdf', Buffer.from('not a pdf'), 'application/pdf').expect(400);
    await up('hr', candidate.id, 'photo.png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png').expect(400);
    await w.as.hr.post(cvPath(candidate.id)).set('Origin', ORIGIN).expect(400); // no file
    expect((await cvRow(candidate.id)).cvFile!.id).toBe(before.id);
  });

  it('removes the CV and its file; a second remove and a download are 404', async () => {
    const { candidate } = await onNewJob();
    await up('hr', candidate.id).expect(200);
    const file = (await cvRow(candidate.id)).cvFile!;

    const res = (await del('hr', candidate.id).expect(200)).body;
    expect(res).toMatchObject({ cvName: null, cv: null });
    expect(await w.prisma.storedFile.findUnique({ where: { id: file.id } })).toBeNull();
    expect(storedFileExists(file.storageKey)).toBe(false);
    expect((await audit('candidate.cv_removed', candidate.id))[0]).toMatchObject({ before: { fileId: file.id } });

    expect((await del('hr', candidate.id).expect(404)).body.code).toBe('candidate_cv.not_found');
    await down('hr', candidate.id).expect(404);
  });

  it('keeps the name in step with the file: renaming a CV file through the edit is 409; a typed name still works without a file', async () => {
    const { candidate } = await onNewJob();
    const typed = (
      await w
        .send('hr', 'patch', `/candidates/${candidate.id}`, { updatedAt: candidate.updatedAt, cvName: 'old-cv.pdf' })
        .expect(200)
    ).body;
    expect(typed).toMatchObject({ cvName: 'old-cv.pdf', cv: null });
    await down('hr', candidate.id).expect(404); // a name from before uploads has no file

    const withFile = (await up('hr', candidate.id).expect(200)).body;
    const renamed = await w
      .send('hr', 'patch', `/candidates/${candidate.id}`, { updatedAt: withFile.updatedAt, cvName: 'other.pdf' })
      .expect(409);
    expect(renamed.body.code).toBe('candidate.cv_file');
    // Other fields still change, and the file stays.
    const edited = (
      await w
        .send('hr', 'patch', `/candidates/${candidate.id}`, { updatedAt: withFile.updatedAt, noticeDays: 45 })
        .expect(200)
    ).body;
    expect(edited).toMatchObject({
      noticeDays: 45,
      cvName: 'Priya Nair CV.pdf',
      cv: { fileName: 'Priya Nair CV.pdf' },
    });
  });

  it('needs Candidates → Edit to change and → View to download; other jobs’ candidates are 404 (BR-HIR-022)', async () => {
    const { candidate } = await onNewJob();
    await up('hr', candidate.id).expect(200);
    for (const who of ['employee', 'teamLead', 'officeAdmin'] as Who[]) {
      await up(who, candidate.id).expect(403);
      await del(who, candidate.id).expect(403);
      await down(who, candidate.id).expect(403);
    }
    // The Recruiter persona is not this job's recruiter.
    await up('recruiter', candidate.id).expect(404);
    await del('recruiter', candidate.id).expect(404);
    await down('recruiter', candidate.id).expect(404);
    await up('hr', '00000000-0000-7000-8000-000000000000').expect(404);

    // On a job they recruit for, they can.
    const own = await onNewJob('recruiter');
    await up('recruiter', own.candidate.id).expect(200);
    await down('recruiter', own.candidate.id).expect(200);
    await del('recruiter', own.candidate.id).expect(200);
  });

  it('lets a panelist download the CV of a candidate they interview, audited; anyone else gets 404 (BR-HIR-049)', async () => {
    const { candidate, appId } = await onNewJob();
    await up('hr', candidate.id).expect(200);
    const panel = (path: string) => w.as.employee.get(path).responseType('blob');

    await panel(`/api/me/candidates/${candidate.id}/cv`).expect(404); // not on a panel yet
    await w
      .send('hr', 'post', '/interviews', {
        applicationId: appId,
        round: 'TECHNICAL',
        date: day,
        time: '10:00',
        durationMin: 60,
        mode: 'TEAMS',
        panelIds: [w.id.employee],
        link: 'https://teams.microsoft.com/l/meetup-join/test',
      })
      .expect(201);

    const view = (await w.as.employee.get(`/api/me/candidates/${candidate.id}`).expect(200)).body;
    expect(view).toMatchObject({ cvName: 'Priya Nair CV.pdf', cv: { fileName: 'Priya Nair CV.pdf' } });
    const got = await panel(`/api/me/candidates/${candidate.id}/cv`).expect(200);
    expect(Buffer.from(got.body as Buffer).equals(PDF)).toBe(true);
    const fileId = (await cvRow(candidate.id)).cvFile!.id;
    expect((await audit('file.downloaded', fileId)).length).toBeGreaterThan(0);

    // Not on this candidate's panel: 404, also for the hiring roles through /me.
    await w.as.recruiter.get(`/api/me/candidates/${candidate.id}/cv`).expect(404);
    // No CV file: 404 candidate_cv.not_found.
    await del('hr', candidate.id).expect(200);
    expect((await w.as.employee.get(`/api/me/candidates/${candidate.id}/cv`).expect(404)).body.code).toBe(
      'candidate_cv.not_found',
    );
  });
});
