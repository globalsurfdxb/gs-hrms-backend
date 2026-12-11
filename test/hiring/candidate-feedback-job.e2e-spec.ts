import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { createTestApp, ORIGIN } from '../app.js';
import { hiringWorld } from './hiring-fixtures.js';

/* The candidate feedback form on a job (INTERVIEW_FEEDBACK_PLAN.md B2; BR-HIR-059; D1, D9). e2e files run one at a
   time on a shared database: the default form changed here is put back afterwards. */
describe('Candidate feedback form on a job', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let prisma: PrismaService;
  let defaultBefore: string | null = null;

  const formBody = () => ({
    name: `Job form ${randomBytes(4).toString('hex')}`,
    remarksLabel: 'Final remarks',
    questions: [{ text: 'How was the interview?', type: 'SINGLE_CHOICE', required: true, choices: ['Good', 'Poor'] }],
  });
  const newForm = async (extra: Record<string, unknown> = {}) =>
    (await w.send('hr', 'post', '/candidate-feedback/forms', { ...formBody(), ...extra }).expect(201)).body;
  const createJob = async (extra: Record<string, unknown>, status = 201) =>
    w.send('hr', 'post', `/requisitions/${await w.approvedRequisition()}/job`, w.jobBody(extra)).expect(status);
  const patch = (jobId: string, body: object) => w.send('hr', 'patch', `/jobs/${jobId}`, body);
  const jobNow = async (jobId: string) => (await w.as.hr.get(`/api/hiring/jobs/${jobId}`).expect(200)).body;

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
    prisma = app.get(PrismaService);
    defaultBefore = (await prisma.candidateFeedbackForm.findFirst({ where: { isDefault: true } }))?.id ?? null;
  });
  afterAll(async () => {
    await prisma.candidateFeedbackForm.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
    if (defaultBefore) {
      await prisma.candidateFeedbackForm.update({ where: { id: defaultBefore }, data: { isDefault: true } });
    }
    await app.close();
  });

  it('a new job asks with the default form when none is chosen; null means none (BR-HIR-059)', async () => {
    const def = await newForm({ isDefault: true });
    const j = (await createJob({}, 201)).body;
    expect(j.candidateFeedback).toEqual({
      form: { id: def.id, name: def.name, archived: false },
      rounds: ['SCREENING_CALL', 'TECHNICAL', 'HR', 'FINAL'],
    });
    const none = (await createJob({ candidateFeedbackFormId: null }, 201)).body;
    expect(none.candidateFeedback.form).toBeNull();

    // The form now counts a job, so it can no longer be deleted (D9) — only archived.
    const list = (await w.as.hr.get('/api/hiring/candidate-feedback/forms').expect(200)).body.forms;
    expect(list.find((f: { id: string }) => f.id === def.id).jobs).toBeGreaterThanOrEqual(1);
    const other = await newForm({ isDefault: true });
    expect(other.isDefault).toBe(true);
    const r = await w.as.hr.delete(`/api/hiring/candidate-feedback/forms/${def.id}`).set('Origin', ORIGIN).expect(409);
    expect(r.body.code).toBe('candidate_feedback_form.in_use');
    expect(r.body.details.jobs).toBeGreaterThanOrEqual(1);
  });

  it('takes a chosen form and rounds in interview order; refuses an archived or unknown form and no rounds', async () => {
    const f = await newForm();
    const j = (await createJob({ candidateFeedbackFormId: f.id, candidateFeedbackRounds: ['FINAL', 'HR', 'HR'] }, 201))
      .body;
    expect(j.candidateFeedback.rounds).toEqual(['HR', 'FINAL']);
    const [row] = (await w.as.superAdmin.get(`/api/admin/audit?action=job.created&entityId=${j.id}`).expect(200)).body
      .items;
    expect(row.after).toMatchObject({ candidateFeedbackFormId: f.id, candidateFeedbackRounds: ['HR', 'FINAL'] });

    const unknown = await createJob({ candidateFeedbackFormId: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a10' }, 400);
    expect(unknown.body.code).toBe('job.invalid_feedback_form');
    const noRounds = await createJob({ candidateFeedbackFormId: f.id, candidateFeedbackRounds: [] }, 400);
    expect(noRounds.body.code).toBe('job.feedback_rounds_required');
    await createJob({ candidateFeedbackRounds: ['LUNCH'] }, 400);

    const archived = await newForm();
    await w
      .send('hr', 'post', `/candidate-feedback/forms/${archived.id}/archive`, {
        updatedAt: archived.updatedAt,
      })
      .expect(200);
    expect((await createJob({ candidateFeedbackFormId: archived.id }, 400)).body.code).toBe(
      'job.invalid_feedback_form',
    );
  });

  it('changes with the job details: history line, audit; a job keeps an archived form it had (D9)', async () => {
    const a = await newForm();
    const b = await newForm();
    const j = (await createJob({ candidateFeedbackFormId: a.id }, 201)).body;

    const changed = (
      await patch(j.id, {
        updatedAt: j.updatedAt,
        candidateFeedbackFormId: b.id,
        candidateFeedbackRounds: ['HR'],
      }).expect(200)
    ).body;
    expect(changed.candidateFeedback).toEqual({ form: { id: b.id, name: b.name, archived: false }, rounds: ['HR'] });
    expect(changed.history.at(-1).text).toBe('Details changed: candidate feedback form, candidate feedback rounds');
    const [row] = (await w.as.superAdmin.get(`/api/admin/audit?action=job.updated&entityId=${j.id}`).expect(200)).body
      .items;
    expect(row.before).toEqual({
      candidateFeedbackFormId: a.id,
      candidateFeedbackRounds: ['SCREENING_CALL', 'TECHNICAL', 'HR', 'FINAL'],
    });
    expect(row.after).toEqual({ candidateFeedbackFormId: b.id, candidateFeedbackRounds: ['HR'] });

    // Archive b: the job keeps it, says so, and other details still change; choosing it again elsewhere is refused.
    const bNow = (await w.as.hr.get(`/api/hiring/candidate-feedback/forms/${b.id}`).expect(200)).body;
    await w.send('hr', 'post', `/candidate-feedback/forms/${b.id}/archive`, { updatedAt: bNow.updatedAt }).expect(200);
    const kept = await jobNow(j.id);
    expect(kept.candidateFeedback.form).toEqual({ id: b.id, name: b.name, archived: true });
    const edited = (
      await patch(j.id, { updatedAt: kept.updatedAt, candidateFeedbackRounds: ['HR', 'FINAL'] }).expect(200)
    ).body;
    expect(edited.candidateFeedback.rounds).toEqual(['HR', 'FINAL']);
    expect(
      (await patch(edited.id, { updatedAt: edited.updatedAt, candidateFeedbackRounds: [] }).expect(400)).body.code,
    ).toBe('job.feedback_rounds_required');

    // Turn it off.
    const off = (await patch(j.id, { updatedAt: edited.updatedAt, candidateFeedbackFormId: null }).expect(200)).body;
    expect(off.candidateFeedback.form).toBeNull();
    // And an archived form cannot be chosen anew.
    expect((await patch(j.id, { updatedAt: off.updatedAt, candidateFeedbackFormId: b.id }).expect(400)).body.code).toBe(
      'job.invalid_feedback_form',
    );
  });

  it('is a job detail: full hiring access with Jobs → Edit only (BR-HIR-048)', async () => {
    const f = await newForm();
    const j = await w.job(true, 'recruiter');
    const now = await jobNow(j.id);
    // The recruiter sees the setting but may not change it; the form picker needs Jobs → View.
    expect((await w.as.recruiter.get(`/api/hiring/jobs/${j.id}`).expect(200)).body.candidateFeedback).toBeDefined();
    await w
      .send('recruiter', 'patch', `/jobs/${j.id}`, { updatedAt: now.updatedAt, candidateFeedbackFormId: f.id })
      .expect(403);
    await w.as.recruiter.get('/api/hiring/candidate-feedback/forms/options').expect(200);
    await w.as.teamLead.get('/api/hiring/candidate-feedback/forms/options').expect(403);
    await w.as.employee.get('/api/hiring/candidate-feedback/forms/options').expect(403);
  });
});
