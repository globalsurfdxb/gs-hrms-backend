import { randomInt, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { CandidateRetentionService } from '../../src/modules/hiring/application/candidate-retention.service.js';
import { createTestApp, ORIGIN } from '../app.js';
import { PDF, removeStoredFile, storedFileExists } from '../files.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* Q10 (decided 2026-12-11): candidates' personal data is removed 12 months after the last activity (BR-HIR-055, the
   daily job) or earlier by HR on request (POST /hiring/candidates/:id/remove-data); removed candidates leave the lists,
   the counts and the duplicate check and can no longer be changed. A panelist's view of a candidate ends 30 days after
   the application ends; a cancelled interview gives no view (BR-HIR-056). The test backdates rows the database keeps
   append-only by lifting the triggers for that one update. Every file this suite stores is removed at the end. */
describe('Candidate retention (Q10)', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const startedAt = new Date();
  const day = new Date(Date.now() + randomInt(200, 2000) * 86_400_000).toISOString().slice(0, 10);
  const DAY = 86_400_000;

  const post = (who: Who, path: string, body?: object) => w.send(who, 'post', path, body);
  const removeData = (who: Who, id: string) => post(who, `/candidates/${id}/remove-data`);
  const detail = async (id: string) => (await w.as.hr.get(`/api/hiring/candidates/${id}`).expect(200)).body;
  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items as {
      actor: { label: string };
      after?: Record<string, unknown>;
    }[];

  /** A Dubai candidate on a new job, with a note and a CV; ended (rejected) unless `end` is false. */
  async function candidate(end = true) {
    const job = await w.job();
    const c = (await post('hr', '/candidates', w.candidate({ jobId: job.id, currentCity: 'Sharjah' })).expect(201))
      .body;
    const appId = c.applications[0].id as string;
    await post('hr', `/candidates/${c.id}/notes`, { text: 'Wants 12k, flexible.' }).expect(201);
    await w.as.hr
      .post(`/api/hiring/candidates/${c.id}/cv`)
      .set('Origin', ORIGIN)
      .attach('file', PDF, { filename: 'Priya Nair CV.pdf', contentType: 'application/pdf' })
      .expect(200);
    if (end) {
      await post('hr', `/applications/${appId}/exit`, {
        exit: 'REJECTED',
        reason: 'Skills mismatch',
        note: 'No SD-WAN',
      }).expect(200);
    }
    return { id: c.id as string, email: c.email as string, phone: c.phone as string, appId, jobId: job.id };
  }

  /** Moves everything the candidate did `days` into the past (the append-only tables only for this update). */
  async function backdate(candidateId: string, days: number) {
    const at = new Date(Date.now() - days * DAY);
    await w.prisma.candidate.update({ where: { id: candidateId }, data: { createdAt: at } });
    await w.prisma.$executeRaw`ALTER TABLE candidate_notes DISABLE TRIGGER USER`;
    await w.prisma.$executeRaw`ALTER TABLE application_stage_changes DISABLE TRIGGER USER`;
    try {
      await w.prisma.candidateNote.updateMany({ where: { candidateId }, data: { at } });
      await w.prisma.stageChange.updateMany({ where: { application: { candidateId } }, data: { at } });
    } finally {
      await w.prisma.$executeRaw`ALTER TABLE candidate_notes ENABLE TRIGGER USER`;
      await w.prisma.$executeRaw`ALTER TABLE application_stage_changes ENABLE TRIGGER USER`;
    }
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

  it('BR-HIR-055: the daily job removes a candidate 12 months after the last activity, and only then', async () => {
    const old = await candidate();
    const recent = await candidate();
    const open = await candidate(false);
    await backdate(old.id, 370);
    await backdate(recent.id, 300);
    await backdate(open.id, 400);
    const cv = (await w.prisma.candidate.findUniqueOrThrow({ where: { id: old.id }, select: { cvFile: true } }))
      .cvFile!;

    expect(await app.get(CandidateRetentionService).run()).toBeGreaterThanOrEqual(1);

    const removed = await detail(old.id);
    expect(removed).toMatchObject({
      name: 'Removed candidate',
      email: `removed-${old.id}@removed.invalid`,
      phone: '',
      currentCity: '',
      currentCompany: '',
      cvName: null,
      cv: null,
      tags: [],
      removedAt: expect.any(String),
      viewer: { canEdit: false, canAddApplication: false, canRemoveData: false },
    });
    expect(removed.notes.map((n: { text: string }) => n.text)).toEqual(['']);
    expect(JSON.stringify(removed)).not.toMatch(/Wants 12k|No SD-WAN|Sharjah/);
    expect(await w.prisma.storedFile.count({ where: { id: cv.id } })).toBe(0);
    expect(storedFileExists(cv.storageKey)).toBe(false);
    const mails = await w.prisma.mailMessage.findMany({ where: { application: { candidateId: old.id } } });
    for (const m of mails) {
      expect(m).toMatchObject({
        toName: 'Removed candidate',
        toAddress: `removed-${old.id}@removed.invalid`,
        body: '',
      });
      expect(['DRAFT', 'QUEUED', 'FAILED']).not.toContain(m.status);
    }
    const row = (await audit('candidate.data_removed', old.id))[0];
    expect(row).toMatchObject({ actor: { label: expect.any(String) }, after: { reason: 'retention', files: 1 } });

    // Less than 12 months, or an application still open: kept.
    for (const kept of [recent, open]) expect((await detail(kept.id)).removedAt).toBeNull();
  });

  it('HR removes a candidate on request: full access with Candidates → Delete; not while in process', async () => {
    const ended = await candidate();
    const inProcess = await candidate(false);

    expect((await removeData('hr', inProcess.id).expect(409)).body.code).toBe('candidate.in_process');
    await post('hr', `/applications/${inProcess.appId}/exit`, { exit: 'ON_HOLD', reason: 'Paused' }).expect(200);
    expect((await removeData('hr', inProcess.id).expect(409)).body.code).toBe('candidate.in_process');

    // Talent Acquisition Manager and Recruiter have no Delete; an unknown id is a 404.
    for (const who of ['taManager', 'recruiter', 'employee'] as const) await removeData(who, ended.id).expect(403);
    await removeData('hr', randomUUID()).expect(404);

    const res = (await removeData('hr', ended.id).expect(200)).body;
    expect(res).toMatchObject({ id: ended.id, name: 'Removed candidate', removedAt: expect.any(String) });
    expect((await audit('candidate.data_removed', ended.id))[0]).toMatchObject({ after: { reason: 'request' } });
    expect((await removeData('hr', ended.id).expect(409)).body.code).toBe('candidate.removed');
  });

  it('a removed candidate leaves the lists and duplicate check and cannot be changed', async () => {
    const c = await candidate();
    const counts = async () => (await w.as.hr.get('/api/hiring/candidates/summary?locationId=Dubai').expect(200)).body;
    const before = await counts();
    await removeData('superAdmin', c.id).expect(200);

    expect((await counts()).total).toBe(before.total - 1);
    const list = (await w.as.hr.get(`/api/hiring/candidates?q=${encodeURIComponent(c.id)}`).expect(200)).body;
    expect(list.items.map((i: { id: string }) => i.id)).not.toContain(c.id);
    const dupes = await w.as.hr.get('/api/hiring/candidates/duplicates').query({ email: c.email, phone: c.phone });
    expect(dupes.body).toEqual([]);
    // The same person can be added again as a new candidate.
    await post('hr', '/candidates', w.candidate({ locationId: 'Dubai', email: c.email, phone: c.phone })).expect(201);

    const refused = async (req: { expect: (s: number) => Promise<{ body: { code: string } }> }) =>
      expect((await req.expect(409)).body.code).toBe('candidate.removed');
    const { updatedAt } = await detail(c.id);
    await refused(w.send('hr', 'patch', `/candidates/${c.id}`, { updatedAt, currentCity: 'Dubai' }));
    await refused(post('hr', `/candidates/${c.id}/notes`, { text: 'Back again' }));
    await refused(w.send('hr', 'put', `/candidates/${c.id}/tags`, { tags: ['x'] }));
    await refused(post('hr', `/candidates/${c.id}/applications`, { jobId: (await w.job()).id }));
    await refused(post('hr', `/applications/${c.appId}/reopen`));
    await refused(post('hr', `/candidates/${c.id}/emails`, { subject: 'Hello', body: 'Are you still looking?' }));
  });

  it('the notes stay append-only: only blanking is allowed, by the removal', async () => {
    const c = await candidate();
    const note = await w.prisma.candidateNote.findFirstOrThrow({ where: { candidateId: c.id } });
    await expect(w.prisma.candidateNote.update({ where: { id: note.id }, data: { text: 'Changed' } })).rejects.toThrow(
      /append-only/,
    );
    await expect(w.prisma.candidateNote.delete({ where: { id: note.id } })).rejects.toThrow(/append-only/);
    const change = await w.prisma.stageChange.findFirstOrThrow({
      where: { applicationId: c.appId, note: { not: null } },
    });
    await expect(
      w.prisma.stageChange.update({ where: { id: change.id }, data: { to: 'HIRED', note: null } }),
    ).rejects.toThrow(/append-only/);
  });

  describe('BR-HIR-056 panelist access', () => {
    const schedule = (appId: string, time: string) =>
      post('hr', '/interviews', {
        applicationId: appId,
        round: 'TECHNICAL',
        date: day,
        time,
        durationMin: 60,
        mode: 'TEAMS',
        panelIds: [w.id.employee],
      }).expect(201);
    const view = (id: string) => w.as.employee.get(`/api/me/candidates/${id}`);

    it('lasts 30 days after the application ends', async () => {
      const c = await candidate(false);
      await schedule(c.appId, '09:00');
      await view(c.id).expect(200);
      await post('hr', `/applications/${c.appId}/exit`, { exit: 'REJECTED', reason: 'Skills mismatch' }).expect(200);
      await view(c.id).expect(200);
      await w.as.employee.get(`/api/me/candidates/${c.id}/cv`).expect(200);

      await backdate(c.id, 31);
      await view(c.id).expect(404);
      await w.as.employee.get(`/api/me/candidates/${c.id}/cv`).expect(404);
    });

    it('stays while the application is on hold, and ends when the candidate is removed', async () => {
      const c = await candidate(false);
      await schedule(c.appId, '10:00');
      await post('hr', `/applications/${c.appId}/exit`, { exit: 'ON_HOLD', reason: 'Paused' }).expect(200);
      await backdate(c.id, 60);
      await view(c.id).expect(200);

      await post('hr', `/applications/${c.appId}/exit`, { exit: 'WITHDRAWN', reason: 'Took another offer' }).expect(
        200,
      );
      await removeData('hr', c.id).expect(200);
      await view(c.id).expect(404);
    });
  });
});
