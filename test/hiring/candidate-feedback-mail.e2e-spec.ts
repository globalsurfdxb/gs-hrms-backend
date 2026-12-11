import { randomBytes, randomInt } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { CandidateFeedbackRequestsService } from '../../src/modules/hiring/application/candidate-feedback-requests.service.js';
import { createTestApp, ORIGIN } from '../app.js';
import { hiringWorld } from './hiring-fixtures.js';

/* Candidate feedback emails (INTERVIEW_FEEDBACK_PLAN.md B4; BR-HIR-064; D6). FEEDBACK_REQUESTED is ASK by default, so
   the email waits as a DRAFT; the reminder rule (OFF by default) is turned on here and put back afterwards. Interviews
   are moved into the past in the database before being completed (D10). */
describe('Candidate feedback emails', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let feedback: CandidateFeedbackRequestsService;
  const day = new Date(Date.now() + randomInt(200, 2000) * 86_400_000).toISOString().slice(0, 10);

  const tokenOf = (linkUrl: string) => linkUrl.split('/').pop()!;
  const messagesOf = (requestId: string) =>
    w.prisma.mailMessage.findMany({ where: { candidateFeedbackRequestId: requestId }, orderBy: { createdAt: 'asc' } });

  async function setRule(key: string, templateId: string | null, mode: string) {
    const r = (await w.as.hr.get('/api/hiring/mail/rules').expect(200)).body.find(
      (x: { key: string }) => x.key === key,
    );
    await w
      .send('hr', 'put', `/mail/rules/${key}`, { templateId, mode, updatedAt: r.updatedAt ?? undefined })
      .expect(200);
  }

  /** A job asking with a one-question form in every round; a candidate on it. */
  async function setup() {
    const form = (
      await w
        .send('hr', 'post', '/candidate-feedback/forms', {
          name: `Mail form ${randomBytes(4).toString('hex')}`,
          remarksLabel: 'Final remarks',
          questions: [{ text: 'How was it?', type: 'SINGLE_CHOICE', required: true, choices: ['Good', 'Poor'] }],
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
          w.jobBody({ publish: true, candidateFeedbackFormId: form.id }),
        )
        .expect(201)
    ).body;
    await w.send('taManager', 'put', `/jobs/${job.id}/recruiter`, { recruiterId: w.id.recruiter }).expect(200);
    const c = (await w.send('hr', 'post', '/candidates', w.candidate({ jobId: job.id })).expect(201)).body;
    return { appId: c.applications[0].id as string, formId: form.id as string };
  }

  /** Schedules, moves into the past and completes an interview; returns the complete response. */
  async function completed(appId: string, round: string, time: string) {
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
    const startsAt = new Date(Date.now() - 2 * 3_600_000);
    await w.prisma.interview.update({
      where: { id: i.id },
      data: { startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000) },
    });
    return (await w.send('hr', 'post', `/interviews/${i.id}/complete`).expect(200)).body;
  }

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
    feedback = app.get(CandidateFeedbackRequestsService);
  });
  afterAll(async () => {
    await setRule('FEEDBACK_REMINDER', 'tpl-feedback-reminder', 'OFF');
    await app.close();
  });

  it('completing makes the request email with the link masked; resend replaces only that request’s email', async () => {
    const { appId } = await setup();
    const technical = await completed(appId, 'TECHNICAL', '09:00');
    expect(technical.mail).toMatchObject({ key: 'FEEDBACK_REQUESTED', status: 'DRAFT', missing: [] });
    const token = tokenOf(technical.candidateFeedback.linkUrl);
    const draft = (await w.as.hr.get(`/api/hiring/mail/messages/${technical.mail.id}`).expect(200)).body;
    expect(draft).toMatchObject({ trigger: 'FEEDBACK_REQUESTED', status: 'DRAFT' });
    expect(draft.body).toContain('[feedback link]');
    expect(draft.body).not.toContain(token);
    expect(draft.subject).toMatch(/How was your interview/);
    const stored = await w.prisma.mailMessage.findUniqueOrThrow({ where: { id: technical.mail.id } });
    expect(stored.candidateFeedbackRequestId).toBe(technical.candidateFeedback.id);
    expect(stored.linksCipher).not.toBeNull();
    expect(stored.linksCipher).not.toContain(token);

    // A second round on the same application has its own email.
    const hr = await completed(appId, 'HR', '11:00');
    expect(hr.mail.status).toBe('DRAFT');

    const again = (
      await w.send('hr', 'post', `/candidate-feedback/requests/${technical.candidateFeedback.id}/resend`).expect(200)
    ).body;
    expect(again.mail).toMatchObject({ key: 'FEEDBACK_REQUESTED', status: 'DRAFT' });
    const first = await messagesOf(technical.candidateFeedback.id);
    expect(first.map((m) => [m.status, m.errorCode])).toEqual([
      ['SKIPPED', 'mail.superseded'],
      ['DRAFT', null],
    ]);
    expect(first[0]!.linksCipher).toBeNull();
    // The HR round's email is untouched: its link still works.
    expect((await messagesOf(hr.candidateFeedback.id)).map((m) => m.status)).toEqual(['DRAFT']);

    // Skip ends the request's waiting emails.
    await w.send('hr', 'post', `/candidate-feedback/requests/${technical.candidateFeedback.id}/skip`).expect(200);
    expect((await messagesOf(technical.candidateFeedback.id)).map((m) => m.status)).toEqual(['SKIPPED', 'SKIPPED']);

    // So does the candidate's answer.
    const page = (
      await request(app.getHttpServer())
        .get('/api/public/candidate-feedback')
        .set('X-Feedback-Token', tokenOf(hr.candidateFeedback.linkUrl))
        .expect(200)
    ).body;
    await request(app.getHttpServer())
      .post('/api/public/candidate-feedback')
      .set('Origin', ORIGIN)
      .set('X-Feedback-Token', tokenOf(hr.candidateFeedback.linkUrl))
      .send({ answers: [{ questionId: page.questions[0].id, choiceIds: [page.questions[0].choices[0].id] }] })
      .expect(204);
    const answered = await messagesOf(hr.candidateFeedback.id);
    expect(answered.map((m) => [m.status, m.errorCode])).toEqual([['SKIPPED', 'mail.superseded']]);
  });

  it('the reminder goes once, 7 days after the link, only when the first email was sent and the rule is on', async () => {
    const { appId } = await setup();
    const sent = await completed(appId, 'TECHNICAL', '13:00');
    const unsent = await completed(appId, 'HR', '15:00');
    const eightDaysAgo = new Date(Date.now() - 8 * 86_400_000);
    for (const r of [sent, unsent]) {
      await w.prisma.candidateFeedbackRequest.update({
        where: { id: r.candidateFeedback.id },
        data: { linkIssuedAt: eightDaysAgo },
      });
    }
    // The first request's email went out (delivery is not what this tests).
    await w.prisma.mailMessage.update({ where: { id: sent.mail.id }, data: { status: 'SENT', linksCipher: null } });

    // Off by default: nothing.
    expect(await feedback.sendReminders()).toBe(0);
    expect((await messagesOf(sent.candidateFeedback.id)).map((m) => m.trigger)).toEqual(['FEEDBACK_REQUESTED']);

    await setRule('FEEDBACK_REMINDER', 'tpl-feedback-reminder', 'ASK');
    expect(await feedback.sendReminders()).toBeGreaterThanOrEqual(1);
    const mails = await messagesOf(sent.candidateFeedback.id);
    expect(mails.map((m) => [m.trigger, m.status])).toEqual([
      ['FEEDBACK_REQUESTED', 'SENT'],
      ['FEEDBACK_REMINDER', 'DRAFT'],
    ]);
    const reminder = mails[1]!;
    expect(reminder.body).not.toContain('[feedback link]');
    expect(reminder.linksCipher).toBeNull();
    expect(reminder.missing).toEqual([]);
    expect(reminder.createdByLabel).toBe('system');

    // Once only; none for the request whose first email never went.
    await feedback.sendReminders();
    expect(await messagesOf(sent.candidateFeedback.id)).toHaveLength(2);
    expect((await messagesOf(unsent.candidateFeedback.id)).map((m) => m.trigger)).toEqual(['FEEDBACK_REQUESTED']);
    const marked = await w.prisma.candidateFeedbackRequest.findUniqueOrThrow({
      where: { id: sent.candidateFeedback.id },
    });
    expect(marked.reminderMailAt).not.toBeNull();
  });
});
