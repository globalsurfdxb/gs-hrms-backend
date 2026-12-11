import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { createTestApp, ORIGIN } from '../app.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* Candidate feedback forms (INTERVIEW_FEEDBACK_PLAN.md B1; BR-HIR-057/058; D2, D9, D12). e2e runs share one database:
   forms made here have unique names, and the default is put back to what it was. */
describe('Candidate feedback forms API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let prisma: PrismaService;
  let defaultBefore: string | null = null;
  const tag = () => randomBytes(4).toString('hex');
  const BASE = '/candidate-feedback/forms';

  const get = (who: Who, path = '') => w.as[who].get(`/api/hiring${BASE}${path}`);
  const post = (who: Who, path: string, body?: object) => w.send(who, 'post', `${BASE}${path}`, body);
  const put = (who: Who, path: string, body?: object) => w.send(who, 'put', `${BASE}${path}`, body);
  const del = (who: Who, path: string) => w.as[who].delete(`/api/hiring${BASE}${path}`).set('Origin', ORIGIN);
  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items;

  const form = (over: object = {}) => ({
    name: `Experience ${tag()}`,
    remarksLabel: 'Anything else?',
    questions: [
      {
        text: 'How was the interview?',
        type: 'SINGLE_CHOICE',
        required: true,
        choices: ['Good', 'Fair', 'Poor'],
      },
      {
        text: 'What went well?',
        type: 'MULTI_CHOICE',
        required: false,
        minPicks: 1,
        maxPicks: 2,
        choices: ['Prepared panel', 'Clear questions', 'On time'],
      },
    ],
    ...over,
  });

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
    prisma = app.get(PrismaService);
    defaultBefore = (await prisma.candidateFeedbackForm.findFirst({ where: { isDefault: true } }))?.id ?? null;
  });
  afterAll(async () => {
    // Put the shared default back.
    await prisma.candidateFeedbackForm.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
    if (defaultBefore) {
      await prisma.candidateFeedbackForm.update({ where: { id: defaultBefore }, data: { isDefault: true } });
    }
    await app.close();
  });

  it('needs Operations → Settings: HR edit, the TA Manager views, everyone else 403 (D2)', async () => {
    await get('hr').expect(200);
    await get('taManager').expect(200);
    for (const who of ['recruiter', 'teamLead', 'officeAdmin', 'employee'] as const) {
      expect((await get(who).expect(403)).body.code).toBe('auth.forbidden');
    }
    await post('taManager', '', form()).expect(403);
    await post('recruiter', '', form()).expect(403);
    await get('hr', '/not-a-uuid').expect(400);
    await get('hr', '/0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a10').expect(404);
  });

  it('adds a form at version 1, cleaned, audited without the question text (BR-HIR-057)', async () => {
    const body = form({ name: `  Spaced ${tag()}\n name ` });
    const f = (await post('hr', '', body).expect(201)).body;
    expect(f.name).toMatch(/^Spaced [0-9a-f]{8} name$/);
    expect(f.isDefault).toBe(false);
    expect(f.current.version).toBe(1);
    expect(f.current.remarksLabel).toBe('Anything else?');
    expect(f.current.remarksMax).toBe(1000);
    expect(f.current.questions).toHaveLength(2);
    expect(f.current.questions[1]).toMatchObject({ type: 'MULTI_CHOICE', minPicks: 1, maxPicks: 2 });
    expect(f.current.questions[0].choices.map((c: { text: string }) => c.text)).toEqual(['Good', 'Fair', 'Poor']);
    expect(f.versions).toHaveLength(1);
    expect(f.usage).toEqual({ jobs: 0, requests: 0 });
    expect(f.viewer).toEqual({ canEdit: true, canDelete: true });
    const [row] = await audit('candidate_feedback_form.created', f.id);
    expect(row.after).toEqual({ name: f.name, version: 1, questions: 2, isDefault: false });

    // The TA Manager reads it but may not change it.
    expect((await get('taManager', `/${f.id}`).expect(200)).body.viewer).toEqual({ canEdit: false, canDelete: false });
    await put('taManager', `/${f.id}`, { ...body, updatedAt: f.updatedAt }).expect(403);
  });

  it('refuses a bad shape: DTO limits and the domain rules (D12)', async () => {
    await post('hr', '', form({ questions: [] })).expect(400);
    await post('hr', '', form({ name: 'ab' })).expect(400);
    const twice = form({
      questions: [{ text: 'Was it fine?', type: 'SINGLE_CHOICE', required: true, choices: ['Yes', 'yes'] }],
    });
    const r = (await post('hr', '', twice).expect(400)).body;
    expect(r.code).toBe('candidate_feedback_form.invalid');
    expect(r.details).toEqual({ path: 'questions.0.choices.1' });
    const picksOnSingle = form({
      questions: [{ text: 'Was it fine?', type: 'SINGLE_CHOICE', required: true, minPicks: 1, choices: ['Yes', 'No'] }],
    });
    expect((await post('hr', '', picksOnSingle).expect(400)).body.code).toBe('candidate_feedback_form.invalid');
    const tooMany = form({
      questions: [{ text: 'Pick some', type: 'MULTI_CHOICE', required: true, maxPicks: 3, choices: ['A', 'B'] }],
    });
    expect((await post('hr', '', tooMany).expect(400)).body.code).toBe('candidate_feedback_form.invalid');
    // A name is unique ignoring case.
    const name = `Unique ${tag()}`;
    await post('hr', '', form({ name })).expect(201);
    expect((await post('hr', '', form({ name: name.toUpperCase() })).expect(409)).body.code).toBe(
      'candidate_feedback_form.name_taken',
    );
  });

  it('saves every change as the next version; older versions stay readable (BR-HIR-058)', async () => {
    const f = (await post('hr', '', form()).expect(201)).body;
    const changed = form({
      name: `${f.name} v2`,
      questions: [{ text: 'Would you apply again?', type: 'SINGLE_CHOICE', required: true, choices: ['Yes', 'No'] }],
    });
    const v2 = (await put('hr', `/${f.id}`, { ...changed, updatedAt: f.updatedAt }).expect(200)).body;
    expect(v2.current.version).toBe(2);
    expect(v2.name).toBe(`${f.name} v2`);
    expect(v2.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    // What a request made from version 1 would be read against.
    const v1 = (await get('hr', `/${f.id}/versions/1`).expect(200)).body;
    expect(v1.questions).toHaveLength(2);
    expect(v1.questions[0].text).toBe('How was the interview?');
    await get('hr', `/${f.id}/versions/9`).expect(404);
    await get('hr', `/${f.id}/versions/99999999999`).expect(404);
    await get('hr', `/${f.id}/versions/0`).expect(404);
    await get('hr', `/${f.id}/versions/x`).expect(400);
    // The updatedAt read before the save is stale now.
    expect((await put('hr', `/${f.id}`, { ...changed, updatedAt: f.updatedAt }).expect(409)).body.code).toBe(
      'candidate_feedback_form.changed',
    );
    const [row] = await audit('candidate_feedback_form.saved', f.id);
    expect(row.after).toEqual({ name: `${f.name} v2`, version: 2, questions: 1 });

    // Versions are never changed in the database either.
    await expect(
      prisma.candidateFeedbackFormVersion.updateMany({ where: { formId: f.id }, data: { remarksLabel: 'Changed' } }),
    ).rejects.toThrow(/never changed/);
  });

  it('keeps one default; the default is never archived or deleted; archived forms leave the job picker (D9)', async () => {
    const a = (await post('hr', '', form({ isDefault: true })).expect(201)).body;
    const b = (await post('hr', '', form()).expect(201)).body;
    expect(a.isDefault).toBe(true);

    const options = (await w.as.recruiter.get('/api/hiring/candidate-feedback/forms/options').expect(200)).body.forms;
    expect(options.find((o: { id: string }) => o.id === a.id)).toEqual({ id: a.id, name: a.name, isDefault: true });
    await w.as.employee.get('/api/hiring/candidate-feedback/forms/options').expect(403);

    expect((await post('hr', `/${a.id}/archive`, { updatedAt: a.updatedAt }).expect(409)).body.code).toBe(
      'candidate_feedback_form.default',
    );
    expect((await del('hr', `/${a.id}`).expect(409)).body.code).toBe('candidate_feedback_form.default');

    const bDefault = (await post('hr', `/${b.id}/default`, { updatedAt: b.updatedAt }).expect(200)).body;
    expect(bDefault.isDefault).toBe(true);
    expect((await get('hr', `/${a.id}`).expect(200)).body.isDefault).toBe(false);
    expect(await prisma.candidateFeedbackForm.count({ where: { isDefault: true } })).toBe(1);
    const [row] = await audit('candidate_feedback_form.default_set', b.id);
    expect(row.before).toEqual({ defaultFormId: a.id });

    const aNow = (await get('hr', `/${a.id}`).expect(200)).body;
    const archived = (await post('hr', `/${a.id}/archive`, { updatedAt: aNow.updatedAt }).expect(200)).body;
    expect(archived.archivedAt).not.toBeNull();
    const after = (await w.as.recruiter.get('/api/hiring/candidate-feedback/forms/options').expect(200)).body.forms;
    expect(after.some((o: { id: string }) => o.id === a.id)).toBe(false);
    // Archived: not changed or made the default until restored.
    expect((await put('hr', `/${a.id}`, { ...form(), updatedAt: archived.updatedAt }).expect(409)).body.code).toBe(
      'candidate_feedback_form.archived',
    );
    expect((await post('hr', `/${a.id}/default`, { updatedAt: archived.updatedAt }).expect(409)).body.code).toBe(
      'candidate_feedback_form.archived',
    );
    const restored = (await post('hr', `/${a.id}/restore`, { updatedAt: archived.updatedAt }).expect(200)).body;
    expect(restored.archivedAt).toBeNull();
    expect((await post('hr', `/${a.id}/restore`, { updatedAt: restored.updatedAt }).expect(409)).body.code).toBe(
      'candidate_feedback_form.not_archived',
    );
  });

  it('deletes a form nothing used, with its versions (D9)', async () => {
    const f = (await post('hr', '', form()).expect(201)).body;
    const saved = (await put('hr', `/${f.id}`, { ...form(), updatedAt: f.updatedAt }).expect(200)).body;
    await del('taManager', `/${f.id}`).expect(403);
    await del('hr', `/${f.id}`).expect(204);
    await get('hr', `/${f.id}`).expect(404);
    expect(await prisma.candidateFeedbackFormVersion.count({ where: { formId: f.id } })).toBe(0);
    const [row] = await audit('candidate_feedback_form.deleted', f.id);
    expect(row.before).toEqual({ name: saved.name, versions: 2 });
  });

  it('lists every form with its current version', async () => {
    const f = (await post('hr', '', form()).expect(201)).body;
    const list = (await get('hr').expect(200)).body.forms;
    expect(list.find((x: { id: string }) => x.id === f.id)).toMatchObject({
      name: f.name,
      version: 1,
      questions: 2,
      archivedAt: null,
    });
  });
});
