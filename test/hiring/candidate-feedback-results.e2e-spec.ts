import { randomBytes, randomInt } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN } from '../app.js';
import { hiringWorld } from './hiring-fixtures.js';

type Who = keyof Awaited<ReturnType<typeof hiringWorld>>['as'];
interface Choice {
  id: string;
  text: string;
}
interface Question {
  id: string;
  text: string;
  choices: Choice[];
}

/* Candidate feedback results (INTERVIEW_FEEDBACK_PLAN.md B5; BR-HIR-063/066). Each run makes its own form and job and
   filters by them, so other tests' requests never count. Interviews are moved into the past before completing (D10). */
describe('Candidate feedback results', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const day = new Date(Date.now() + randomInt(200, 2000) * 86_400_000).toISOString().slice(0, 10);
  const REMARKS = `Secret remark ${randomBytes(4).toString('hex')}`;

  const get = (who: Who, path: string) => w.as[who].get(`/api/hiring${path}`);
  const submit = (token: string, body: object) =>
    request(app.getHttpServer())
      .post('/api/public/candidate-feedback')
      .set('Origin', ORIGIN)
      .set('X-Feedback-Token', token)
      .send(body);

  let formId: string;
  let jobId: string;
  let questions: Question[];
  const names: string[] = [];

  /** A candidate on the job with a completed TECHNICAL interview: the request and its link. */
  async function asked(time: string) {
    const c = (await w.send('hr', 'post', '/candidates', w.candidate({ jobId })).expect(201)).body;
    names.push(c.name);
    const i = (
      await w
        .send('hr', 'post', '/interviews', {
          applicationId: c.applications[0].id,
          round: 'TECHNICAL',
          date: day,
          time,
          durationMin: 60,
          mode: 'TEAMS',
          panelIds: [w.id.teamLead],
          link: 'https://teams.microsoft.com/l/meetup-join/test',
        })
        .expect(201)
    ).body;
    const startsAt = new Date(Date.now() - 2 * 3_600_000);
    await w.prisma.interview.update({
      where: { id: i.id },
      data: { startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000) },
    });
    const done = (await w.send('hr', 'post', `/interviews/${i.id}/complete`).expect(200)).body;
    return {
      id: done.candidateFeedback.id as string,
      token: done.candidateFeedback.linkUrl.split('/').pop() as string,
    };
  }

  const answer = (token: string, single: number, multi: number[] | null) =>
    submit(token, {
      answers: [
        { questionId: questions[0].id, choiceIds: [questions[0].choices[single].id] },
        ...(multi ? [{ questionId: questions[1].id, choiceIds: multi.map((m) => questions[1].choices[m].id) }] : []),
      ],
      remarks: REMARKS,
    }).expect(204);

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
    const form = (
      await w
        .send('hr', 'post', '/candidate-feedback/forms', {
          name: `Results form ${randomBytes(4).toString('hex')}`,
          remarksLabel: 'Anything else?',
          questions: [
            { text: 'How was the interview?', type: 'SINGLE_CHOICE', required: true, choices: ['Good', 'Poor'] },
            {
              text: 'What went well?',
              type: 'MULTI_CHOICE',
              required: false,
              choices: ['Timing', 'Questions', 'Panel'],
            },
          ],
        })
        .expect(201)
    ).body;
    formId = form.id;
    questions = (await get('hr', `/candidate-feedback/forms/${formId}`).expect(200)).body.current.questions;
    const requisitionId = await w.approvedRequisition();
    const job = (
      await w
        .send(
          'hr',
          'post',
          `/requisitions/${requisitionId}/job`,
          w.jobBody({ publish: true, candidateFeedbackFormId: formId, candidateFeedbackRounds: ['TECHNICAL'] }),
        )
        .expect(201)
    ).body;
    jobId = job.id;
    await w.send('taManager', 'put', `/jobs/${jobId}/recruiter`, { recruiterId: w.id.recruiter }).expect(200);
  });
  afterAll(() => app.close());

  it('hides the counts below 3 answers, then shows anonymous totals per version (BR-HIR-063/066)', async () => {
    const a = await asked('09:00');
    const b = await asked('10:00');
    await answer(a.token, 0, [0, 1]);
    await answer(b.token, 1, null);

    // The job's recruiter sees the totals of their job — hidden while there are 2 answers.
    const early = (await get('recruiter', `/jobs/${jobId}/candidate-feedback`).expect(200)).body;
    expect(early).toMatchObject({ requests: 2, answered: 2, responseRate: 100 });
    expect(early.versions).toHaveLength(1);
    expect(early.versions[0]).toMatchObject({ answered: 2, shown: false });
    expect(early.versions[0].questions[0].answered).toBeNull();
    expect(early.versions[0].questions[0].choices.map((c: { count: unknown }) => c.count)).toEqual([null, null]);

    const c = await asked('11:00');
    await answer(c.token, 0, [1]);
    const skipped = await asked('12:00');
    await w.send('hr', 'post', `/candidate-feedback/requests/${skipped.id}/skip`).expect(200);
    await asked('13:00'); // still open

    const s = (await get('hr', `/candidate-feedback/summary?formId=${formId}`).expect(200)).body;
    expect(s).toMatchObject({ requests: 5, open: 1, answered: 3, skipped: 1, closed: 0, responseRate: 75 });
    const [v] = s.versions;
    expect(v).toMatchObject({ form: { id: formId }, version: 1, answered: 3, shown: true });
    expect(v.questions[0]).toMatchObject({ text: 'How was the interview?', answered: 3 });
    expect(v.questions[0].choices.map((x: Choice & { count: number }) => [x.text, x.count])).toEqual([
      ['Good', 2],
      ['Poor', 1],
    ]);
    expect(v.questions[1]).toMatchObject({ answered: 2 });
    expect(v.questions[1].choices.map((x: Choice & { count: number }) => [x.text, x.count])).toEqual([
      ['Timing', 1],
      ['Questions', 2],
      ['Panel', 0],
    ]);
    // Anonymous: never a name or the remarks.
    const json = JSON.stringify(s);
    expect(json).not.toContain(REMARKS);
    for (const n of names) expect(json).not.toContain(n);

    // The job's totals match; the filters narrow.
    const jobTotals = (await get('recruiter', `/jobs/${jobId}/candidate-feedback`).expect(200)).body;
    expect(jobTotals).toMatchObject({ requests: 5, answered: 3, responseRate: 75 });
    expect(jobTotals.versions[0].shown).toBe(true);
    expect((await get('hr', `/candidate-feedback/summary?jobId=${jobId}`).expect(200)).body.answered).toBe(3);
    const later = (await get('hr', `/candidate-feedback/summary?formId=${formId}&from=2099-01-01`).expect(200)).body;
    expect(later).toMatchObject({ requests: 0, answered: 0, responseRate: null, versions: [] });
    const before = (await get('hr', `/candidate-feedback/summary?jobId=${jobId}&to=2000-01-01`).expect(200)).body;
    expect(before.requests).toBe(0);
  });

  it('exports an anonymous CSV, audited with its filters and row count (BR-HIR-066)', async () => {
    const res = await get('hr', `/candidate-feedback/export?formId=${formId}`).expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="candidate-feedback-/);
    expect(res.headers['cache-control']).toBe('no-store');
    const lines = res.text.split('\r\n');
    expect(lines[0]).toBe('Job,Location,Form,Version,Round,Interview date,Submitted,Question 1,Question 2');
    expect(lines).toHaveLength(4);
    expect(lines.slice(1).every((l) => l.includes('Technical'))).toBe(true);
    expect(res.text).toContain('How was the interview?: Good');
    expect(res.text).toContain('What went well?: Timing; Questions');
    expect(res.text).toContain('What went well?: (no answer)');
    expect(res.text).not.toContain(REMARKS);
    for (const n of names) expect(res.text).not.toContain(n);

    const audit = await w.prisma.auditLog.findFirst({
      where: { action: 'candidate_feedback.exported' },
      orderBy: { at: 'desc' },
    });
    expect(audit?.after).toEqual({ formId, rows: 3 });
  });

  it('refuses callers without access and bad filters (403 / 404 / 400)', async () => {
    // Summary and CSV: Hiring reports and full access.
    for (const who of ['recruiter', 'teamLead', 'employee'] as const) {
      await get(who, '/candidate-feedback/summary').expect(403);
      await get(who, '/candidate-feedback/export').expect(403);
    }
    // A job's totals: Jobs → View, own jobs only.
    await get('employee', `/jobs/${jobId}/candidate-feedback`).expect(403);
    await get('teamLead', `/jobs/${jobId}/candidate-feedback`).expect(403);
    const other = await w.job(true, 'taManager');
    expect((await get('recruiter', `/jobs/${other.id}/candidate-feedback`).expect(404)).body.code).toBe(
      'job.not_found',
    );
    await get('hr', `/jobs/${other.id}/candidate-feedback`).expect(200);
    await get('hr', '/jobs/0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a99/candidate-feedback').expect(404);
    await get('hr', '/jobs/not-a-uuid/candidate-feedback').expect(400);

    expect((await get('hr', '/candidate-feedback/summary?from=2026-12-05&to=2026-12-04').expect(400)).body.code).toBe(
      'candidate_feedback.date_range',
    );
    await get('hr', '/candidate-feedback/summary?from=2026-02-30').expect(400);
    await get('hr', '/candidate-feedback/summary?formId=nope').expect(400);
    await get('hr', '/candidate-feedback/export?to=yesterday').expect(400);
  });
});
