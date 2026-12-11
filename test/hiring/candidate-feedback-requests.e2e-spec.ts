import { randomBytes, randomInt } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { CandidateFeedbackRequestsService } from '../../src/modules/hiring/application/candidate-feedback-requests.service.js';
import { createTestApp, ORIGIN } from '../app.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* Candidate feedback requests and the candidate's link (INTERVIEW_FEEDBACK_PLAN.md B3; BR-HIR-060…063, 065; D3, D5, D6,
   D8, D10). Each test makes its own form and job, so the shared default form is not touched. Interviews must be
   scheduled in the future; they are moved into the past in the database before being completed (D10). */
describe('Candidate feedback requests', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const day = new Date(Date.now() + randomInt(200, 2000) * 86_400_000).toISOString().slice(0, 10);
  const REMARKS = `The panel was kind ${randomBytes(4).toString('hex')}`;

  const get = (who: Who, path: string) => w.as[who].get(`/api/hiring${path}`);
  const pub = () => request(app.getHttpServer());
  const openLink = (token?: string) => {
    const r = pub().get('/api/public/candidate-feedback');
    return token === undefined ? r : r.set('X-Feedback-Token', token);
  };
  const submitLink = (token: string, body: object) =>
    pub().post('/api/public/candidate-feedback').set('Origin', ORIGIN).set('X-Feedback-Token', token).send(body);
  const tokenOf = (linkUrl: string) => linkUrl.split('/').pop()!;

  /** A form with a required single choice and an optional multiple choice (2–3 picks); a job asking with it in the
      given rounds, recruited by the Recruiter; a candidate on it. */
  async function setup(rounds = ['TECHNICAL', 'HR']) {
    const form = (
      await w
        .send('hr', 'post', '/candidate-feedback/forms', {
          name: `Requests form ${randomBytes(4).toString('hex')}`,
          remarksLabel: 'Anything else?',
          questions: [
            { text: 'How was the interview?', type: 'SINGLE_CHOICE', required: true, choices: ['Good', 'Poor'] },
            {
              text: 'What went well?',
              type: 'MULTI_CHOICE',
              required: false,
              minPicks: 2,
              maxPicks: 3,
              choices: ['Timing', 'Questions', 'Panel', 'Venue'],
            },
          ],
        })
        .expect(201)
    ).body;
    const requisitionId = await w.approvedRequisition();
    const job = (
      await w
        .send(
          'hr',
          'post',
          `/requisitions/${requisitionId}/job`,
          w.jobBody({ publish: true, candidateFeedbackFormId: form.id, candidateFeedbackRounds: rounds }),
        )
        .expect(201)
    ).body;
    await w.send('taManager', 'put', `/jobs/${job.id}/recruiter`, { recruiterId: w.id.recruiter }).expect(200);
    const c = (await w.send('hr', 'post', '/candidates', w.candidate({ jobId: job.id })).expect(201)).body;
    const version = (await get('hr', `/candidate-feedback/forms/${form.id}`).expect(200)).body.current;
    return {
      form,
      job,
      candidateId: c.id as string,
      appId: c.applications[0].id as string,
      questions: version.questions,
    };
  }

  async function interview(appId: string, round: string, time = '10:00') {
    const i = (
      await w
        .send('hr', 'post', '/interviews', {
          applicationId: appId,
          round,
          date: day,
          time,
          durationMin: 60,
          mode: 'TEAMS',
          panelIds: [w.id.teamLead],
          link: 'https://teams.microsoft.com/l/meetup-join/test',
        })
        .expect(201)
    ).body;
    return i.id as string;
  }

  /** Moves the interview into the past (D10) and completes it. */
  async function complete(interviewId: string, hoursAgo = 2) {
    const startsAt = new Date(Date.now() - hoursAgo * 3_600_000);
    await w.prisma.interview.update({
      where: { id: interviewId },
      data: { startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000) },
    });
    return (await w.send('hr', 'post', `/interviews/${interviewId}/complete`).expect(200)).body;
  }

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });
  afterAll(() => app.close());

  it('refuses completing an interview before it starts (D10)', async () => {
    const { appId } = await setup();
    const id = await interview(appId, 'TECHNICAL');
    const res = await w.send('hr', 'post', `/interviews/${id}/complete`).expect(409);
    expect(res.body.code).toBe('interview.not_started');
    expect(await w.prisma.candidateFeedbackRequest.count({ where: { interviewId: id } })).toBe(0);
  });

  it('asks on completing, shows the page, takes the answers once and splits who sees them', async () => {
    const { appId, candidateId, job, questions } = await setup();
    const [single, multi] = questions;
    const interviewId = await interview(appId, 'TECHNICAL');
    const done = await complete(interviewId);
    expect(done.status).toBe('COMPLETED');
    expect(done.candidateFeedback).toMatchObject({ status: 'OPEN', linkLastDay: expect.any(String) });
    expect(done.candidateFeedback.linkUrl).toMatch(/\/feedback\/[A-Za-z0-9_-]{43}$/);
    const token = tokenOf(done.candidateFeedback.linkUrl);
    const stored = await w.prisma.candidateFeedbackRequest.findUniqueOrThrow({ where: { interviewId } });
    expect(stored.linkTokenHash).not.toContain(token);

    // The candidate's page: job, round and date only.
    const page = (await openLink(token).expect(200)).body;
    expect(page).toMatchObject({
      company: expect.any(String),
      jobTitle: expect.any(String),
      round: 'TECHNICAL',
      roundLabel: 'Technical interview',
      interviewDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      remarks: { label: 'Anything else?', maxLength: 1000 },
    });
    expect(page.questions).toHaveLength(2);
    expect(Object.keys(page).sort()).toEqual(
      ['company', 'interviewDate', 'jobTitle', 'lastDay', 'questions', 'remarks', 'round', 'roundLabel'].sort(),
    );
    for (const bad of [undefined, 'junk', randomBytes(32).toString('base64url')]) {
      expect((await openLink(bad).expect(404)).body.code).toBe('feedback_link.invalid');
    }

    // HR see it waiting and opened; the recruiter sees the status only; no access for the others.
    const list = (await get('hr', `/candidate-feedback/requests?candidateId=${candidateId}`).expect(200)).body.items;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      state: 'WAITING',
      interview: { id: interviewId, round: 'TECHNICAL' },
      job: { id: job.id },
      answers: [],
      remarks: null,
      viewer: { canResend: true, canSkip: true, canSeeAnswers: true },
    });
    expect(list[0].openedAt).not.toBeNull();
    const mine = (await get('recruiter', `/candidate-feedback/requests?jobId=${job.id}`).expect(200)).body.items;
    expect(mine).toHaveLength(1);
    expect(mine[0]).not.toHaveProperty('answers');
    expect(mine[0]).not.toHaveProperty('remarks');
    expect(mine[0].viewer.canSeeAnswers).toBe(false);
    for (const who of ['teamLead', 'employee'] as const) {
      await get(who, `/candidate-feedback/requests?jobId=${job.id}`).expect(403);
      await get(who, `/candidate-feedback/requests/${list[0].id}`).expect(403);
    }

    // BR-HIR-062: the answers are checked, and the submit needs the HRMS origin.
    const bad = await submitLink(token, { answers: [] }).expect(400);
    expect(bad.body).toMatchObject({
      code: 'feedback_link.invalid_answers',
      details: { questions: [{ questionId: single.id, problem: 'required' }] },
    });
    const wrong = await submitLink(token, {
      answers: [
        { questionId: single.id, choiceIds: [multi.choices[0].id] },
        { questionId: multi.id, choiceIds: [multi.choices[0].id] },
      ],
    }).expect(400);
    expect(wrong.body.details.questions).toEqual([
      { questionId: single.id, problem: 'unknown_choice' },
      { questionId: multi.id, problem: 'too_few' },
    ]);
    await pub().post('/api/public/candidate-feedback').set('X-Feedback-Token', token).send({ answers: [] }).expect(403);
    await submitLink(token, { answers: [], remarks: 'x'.repeat(1001) }).expect(400);

    const answers = [
      { questionId: single.id, choiceIds: [single.choices[1].id] },
      { questionId: multi.id, choiceIds: [multi.choices[0].id, multi.choices[2].id] },
    ];
    await submitLink(token, { answers, remarks: `  ${REMARKS}\r\n` }).expect(204);
    // Once: the link is dead now.
    expect((await submitLink(token, { answers }).expect(404)).body.code).toBe('feedback_link.invalid');
    await openLink(token).expect(404);

    const detail = (await get('hr', `/candidate-feedback/requests/${list[0].id}`).expect(200)).body;
    expect(detail).toMatchObject({ status: 'ANSWERED', state: 'ANSWERED', linkLastDay: null, remarks: REMARKS });
    expect(detail.answers).toEqual(
      expect.arrayContaining(answers.map((a) => ({ ...a, choiceIds: expect.arrayContaining(a.choiceIds) }))),
    );
    expect(detail.questions).toHaveLength(2);
    expect(detail.viewer).toMatchObject({ canResend: false, canSkip: false });
    const theirs = (await get('recruiter', `/candidate-feedback/requests/${list[0].id}`).expect(200)).body;
    expect(theirs.status).toBe('ANSWERED');
    expect(theirs).not.toHaveProperty('remarks');
    expect(theirs).not.toHaveProperty('answers');

    for (const action of ['resend', 'skip']) {
      const res = await w.send('hr', 'post', `/candidate-feedback/requests/${list[0].id}/${action}`).expect(409);
      expect(res.body.code).toBe('candidate_feedback.not_open');
    }

    // Audited without the token, the choices or the remarks.
    const audit = await w.prisma.auditLog.findMany({ where: { entityId: list[0].id }, orderBy: { at: 'asc' } });
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'candidate_feedback.requested',
        'candidate_feedback.opened',
        'candidate_feedback.submitted',
      ]),
    );
    const text = JSON.stringify(audit, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
    expect(text).not.toContain(REMARKS);
    expect(text).not.toContain(token);
    expect(text).not.toContain(multi.choices[2].id);
    const submitted = audit.find((a) => a.action === 'candidate_feedback.submitted')!;
    expect(submitted.actorLabel).toBe('Candidate (feedback link)');
    expect(submitted.after).toEqual({ questions: expect.arrayContaining([single.id, multi.id]), remarksGiven: true });

    // D9: a form with a request can no longer be deleted.
    const form = (await get('hr', `/candidate-feedback/forms/${detail.form.id}`).expect(200)).body;
    expect(form.usage).toMatchObject({ jobs: 1, requests: 1 });
    expect(form.viewer.canDelete).toBe(false);
  });

  it('asks only for the job’s rounds; resend replaces the link, skip ends it, expiry and the resend window', async () => {
    const { appId, job } = await setup(['HR']);
    const screening = await complete(await interview(appId, 'SCREENING_CALL', '09:00'));
    expect(screening.candidateFeedback).toBeNull();

    const hrRound = await complete(await interview(appId, 'HR', '11:00'));
    const first = tokenOf(hrRound.candidateFeedback.linkUrl);
    const id = hrRound.candidateFeedback.id as string;

    await w.send('teamLead', 'post', `/candidate-feedback/requests/${id}/resend`).expect(403);
    const again = (await w.send('hr', 'post', `/candidate-feedback/requests/${id}/resend`).expect(200)).body;
    expect(again).toMatchObject({ status: 'OPEN', resendCount: 1 });
    const second = tokenOf(again.linkUrl);
    expect(second).not.toBe(first);
    await openLink(first).expect(404);
    await openLink(second).expect(200);
    // The link is shown once: a later read does not carry it.
    expect((await get('hr', `/candidate-feedback/requests/${id}`).expect(200)).body).not.toHaveProperty('linkUrl');

    // Expired 14 days after issue: the same 404, shown as EXPIRED; HR may still send a new one.
    await w.prisma.candidateFeedbackRequest.update({
      where: { id },
      data: { linkIssuedAt: new Date(Date.now() - 16 * 86_400_000) },
    });
    await openLink(second).expect(404);
    expect((await get('hr', `/candidate-feedback/requests?jobId=${job.id}`).expect(200)).body.items[0].state).toBe(
      'EXPIRED',
    );
    // D6: no new link more than 30 days after the interview.
    const old = new Date(Date.now() - 40 * 86_400_000);
    await w.prisma.interview.update({
      where: { id: hrRound.id },
      data: { startsAt: old, endsAt: new Date(old.getTime() + 3_600_000) },
    });
    const late = await w.send('hr', 'post', `/candidate-feedback/requests/${id}/resend`).expect(409);
    expect(late.body.code).toBe('candidate_feedback.resend_window');

    // The job's recruiter (Interviews → Edit, own job) may skip; the link ends.
    const skipped = (await w.send('recruiter', 'post', `/candidate-feedback/requests/${id}/skip`).expect(200)).body;
    expect(skipped).toMatchObject({ status: 'SKIPPED', state: 'SKIPPED', skippedBy: { id: w.id.recruiter } });
    await w.send('hr', 'post', `/candidate-feedback/requests/${id}/skip`).expect(409);
    await get('hr', `/candidate-feedback/requests/00000000-0000-7000-8000-000000000000`).expect(404);
  });

  it('closes open requests and clears remarks when the candidate’s data is removed; remarks go after 12 months', async () => {
    const { appId, candidateId, questions } = await setup();
    const answered = await complete(await interview(appId, 'TECHNICAL', '08:00'));
    await submitLink(tokenOf(answered.candidateFeedback.linkUrl), {
      answers: [{ questionId: questions[0].id, choiceIds: [questions[0].choices[0].id] }],
      remarks: REMARKS,
    }).expect(204);
    const waiting = await complete(await interview(appId, 'HR', '12:00'));
    const waitingToken = tokenOf(waiting.candidateFeedback.linkUrl);

    // D8: the daily job blanks remarks 12 months after submission; the choices stay.
    await w.prisma.candidateFeedbackRequest.update({
      where: { id: answered.candidateFeedback.id },
      data: { submittedAt: new Date(Date.now() - 400 * 86_400_000) },
    });
    expect(await app.get(CandidateFeedbackRequestsService).clearOldRemarks()).toBeGreaterThanOrEqual(1);
    const cleared = (await get('hr', `/candidate-feedback/requests/${answered.candidateFeedback.id}`).expect(200)).body;
    expect(cleared).toMatchObject({ remarks: null, remarksCleared: true, status: 'ANSWERED' });
    expect(cleared.answers).toHaveLength(1);

    await w
      .send('hr', 'post', `/applications/${appId}/exit`, { exit: 'REJECTED', reason: 'Skills mismatch' })
      .expect(200);
    // D5: still valid after a rejection.
    await openLink(waitingToken).expect(200);
    await w.send('hr', 'post', `/candidates/${candidateId}/remove-data`).expect(200);
    await openLink(waitingToken).expect(404);
    const closed = await w.prisma.candidateFeedbackRequest.findUniqueOrThrow({
      where: { id: waiting.candidateFeedback.id },
    });
    expect(closed).toMatchObject({ status: 'CLOSED', linkTokenHash: null });
  });
});
