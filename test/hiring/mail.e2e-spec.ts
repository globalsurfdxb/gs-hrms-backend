import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { SYSTEM_ACTOR } from '../../src/core/audit/audit.service.js';
import { MailOutboxService } from '../../src/modules/hiring/application/mail-outbox.service.js';
import { createTestApp, ORIGIN } from '../app.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* Candidate email (hiring step 8b, BR-HIR-035…042, M1–M4). Jobs run inline in e2e (JOBS_MODE=inline), so a queued
   email is delivered before the request returns: SENT when SMTP_URL points at Mailpit (docker compose / CI), FAILED
   with mail.not_configured otherwise. e2e runs share one database: templates made here have unique names, the one
   built-in changed is reset, and the stage rules changed are put back. Drafts are made the way 8c will make them —
   through MailOutboxService.fromRule. */
describe('Candidate email API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let outbox: MailOutboxService;
  const smtp = !!process.env['SMTP_URL'];
  const MAILPIT = process.env['MAILPIT_API'] ?? 'http://localhost:8025';
  const delivered = smtp ? 'SENT' : 'FAILED';
  const tag = () => randomBytes(4).toString('hex');

  const get = (who: Who, path: string) => w.as[who].get(`/api/hiring${path}`);
  const put = (who: Who, path: string, body?: object) => w.send(who, 'put', path, body);
  const post = (who: Who, path: string, body?: object) => w.send(who, 'post', path, body);
  const del = (who: Who, path: string) => w.as[who].delete(`/api/hiring${path}`).set('Origin', ORIGIN);
  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items;

  /** A candidate on a new job recruited by `recruiter`. */
  async function candidateOn(recruiter: Who = 'recruiter') {
    const job = await w.job(true, recruiter);
    const c = (await post('hr', '/candidates', w.candidate({ jobId: job.id })).expect(201)).body;
    return { candidateId: c.id as string, appId: c.applications[0].id as string, email: c.email as string };
  }

  async function mailpit(query: string) {
    for (let i = 0; i < 50; i++) {
      const r = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(query)}`)).json()) as {
        messages: { ID: string }[];
      };
      if (r.messages[0]) {
        return (await (await fetch(`${MAILPIT}/api/v1/message/${r.messages[0].ID}`)).json()) as {
          Subject: string;
          Text: string;
          HTML: string;
          Cc: { Address: string }[] | null;
        };
      }
      await new Promise((ok) => setTimeout(ok, 200));
    }
    throw new Error('mail not found in Mailpit');
  }

  async function setRule(key: string, templateId: string | null, mode: string, status = 200) {
    const r = (await get('hr', '/mail/rules').expect(200)).body.find((x: { key: string }) => x.key === key);
    return put('hr', `/mail/rules/${key}`, { templateId, mode, updatedAt: r.updatedAt }).expect(status);
  }

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
    outbox = app.get(MailOutboxService);
  });
  afterAll(() => app.close());

  describe('templates (BR-HIR-035…037)', () => {
    it('need Operations → Settings (Q3)', async () => {
      const list = (await get('hr', '/mail/templates').expect(200)).body;
      expect(list.templates.filter((t: { builtIn: boolean }) => t.builtIn)).toHaveLength(17);
      expect(list.fields.find((f: { key: string }) => f.key === 'offer.link').marker).toBe('[offer link]');
      await get('taManager', '/mail/templates').expect(200);
      expect((await get('recruiter', '/mail/templates').expect(403)).body.code).toBe('auth.forbidden');
      await get('teamLead', '/mail/templates').expect(403);
      await get('officeAdmin', '/mail/templates').expect(403);
      await get('employee', '/mail/templates').expect(403);
      await post('recruiter', '/mail/templates', {}).expect(403);
      await post('taManager', '/mail/templates', {}).expect(403);
      await post('hr', '/mail/templates', {}).expect(400);
      await get('hr', '/mail/templates/tpl-nope').expect(404);
    });

    it('checks fields, names and concurrent changes; deletes only unused, own templates', async () => {
      const name = `Second interview ${tag()}`;
      const body = {
        name,
        category: 'INTERVIEW',
        subject: 'Second interview: {{job.title}}\r\nBcc: x@example.com',
        body: 'Hi {{candidate.firstName}},\n\nSee you on {{interview.date}}.',
        attachments: ['Job description'],
      };
      const bad = await post('hr', '/mail/templates', { ...body, body: 'Pay {{salary}} {{ salary }}' }).expect(400);
      expect(bad.body).toMatchObject({ code: 'mail_template.unknown_fields', details: { fields: ['salary'] } });
      await post('hr', '/mail/templates', { ...body, attachments: ['Passport'] }).expect(400);

      const t = (await post('hr', '/mail/templates', body).expect(201)).body;
      expect(t).toMatchObject({
        builtIn: false,
        edited: false,
        subject: 'Second interview: {{job.title}} Bcc: x@example.com',
      });
      expect(t.id).toMatch(/^tpl-/);
      expect(await audit('mail_template.created', t.id)).toHaveLength(1);

      // Unique ignoring case — also against a built-in nobody has edited (its name lives in code).
      expect((await post('hr', '/mail/templates', { ...body, name: name.toUpperCase() }).expect(409)).body.code).toBe(
        'mail_template.name_taken',
      );
      await post('hr', '/mail/templates', { ...body, name: 'offer REMINDER' }).expect(409);

      await put('hr', `/mail/templates/${t.id}`, { ...body, updatedAt: '2020-01-01T00:00:00.000Z' }).expect(409);
      const changed = (
        await put('hr', `/mail/templates/${t.id}`, { ...body, category: 'OTHER', updatedAt: t.updatedAt }).expect(200)
      ).body;
      expect(changed.category).toBe('OTHER');

      // A stage email that sends it blocks the delete; the TA Manager only views settings.
      await setRule('SCREENING', t.id, 'ASK', 200);
      const inUse = await del('hr', `/mail/templates/${t.id}`).expect(409);
      expect(inUse.body).toMatchObject({ code: 'mail_template.in_use', details: { rules: ['SCREENING'] } });
      expect((await get('hr', `/mail/templates/${t.id}`).expect(200)).body.usedBy).toEqual(['SCREENING']);
      await setRule('SCREENING', 'tpl-shortlisted', 'ASK', 200);
      await del('taManager', `/mail/templates/${t.id}`).expect(403);
      await del('hr', `/mail/templates/${t.id}`).expect(204);
      await get('hr', `/mail/templates/${t.id}`).expect(404);
      expect(await audit('mail_template.deleted', t.id)).toHaveLength(1);
    });

    it('lets a built-in be edited and reset, never deleted', async () => {
      const id = 'tpl-assignment';
      await del('hr', `/mail/templates/${id}`).expect(409);
      const before = (await get('hr', `/mail/templates/${id}`).expect(200)).body;
      if (before.edited) await post('hr', `/mail/templates/${id}/reset`).expect(200);
      const now = (await get('hr', `/mail/templates/${id}`).expect(200)).body;
      const edited = (
        await put('hr', `/mail/templates/${id}`, {
          name: now.name,
          category: now.category,
          subject: now.subject,
          body: `${now.body}\n\nP.S. Two days is fine too.`,
          updatedAt: now.updatedAt, // null while never edited, as the page sends it
        }).expect(200)
      ).body;
      expect(edited).toMatchObject({ builtIn: true, edited: true });
      const reset = (await post('hr', `/mail/templates/${id}/reset`).expect(200)).body;
      expect(reset).toMatchObject({ builtIn: true, edited: false, body: now.body });
      expect((await post('hr', `/mail/templates/${id}/reset`).expect(409)).body.code).toBe('mail_template.not_edited');
      expect(await audit('mail_template.reset', id)).not.toHaveLength(0);
    });

    it('previews with sample values: text and escaped HTML with the link', async () => {
      const p = (await post('hr', '/mail/templates/preview', { templateId: 'tpl-offer' }).expect(200)).body;
      expect(p.subject).toContain('Network Engineer');
      expect(p.text).toContain('https://hrms.example.com/offer/respond/sample');
      expect(p.html).toContain('<a href="https://hrms.example.com/offer/respond/sample">');
      const raw = (
        await post('hr', '/mail/templates/preview', {
          subject: 'Hi',
          body: '<script>alert(1)</script> {{candidate.firstName}} {{nope}}',
        }).expect(200)
      ).body;
      expect(raw.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; Hamza {{nope}}');
      expect(raw.unknownFields).toEqual(['nope']);
      await post('recruiter', '/mail/templates/preview', { templateId: 'tpl-offer' }).expect(403);
    });
  });

  describe('stage rules and settings (BR-HIR-038, M4)', () => {
    it('lists the stage emails and needs a template to send', async () => {
      const rules = (await get('hr', '/mail/rules').expect(200)).body;
      expect(rules.map((r: { key: string }) => r.key)).toHaveLength(16);
      expect((await setRule('REJECTED', null, 'ASK', 400)).body.code).toBe('mail_rule.template_required');
      expect((await setRule('REJECTED', 'tpl-nope', 'ASK', 400)).body.code).toBe('mail_rule.invalid_template');
      const warned = (await setRule('REJECTED', 'tpl-offer', 'ASK', 200)).body;
      expect(warned.warnings).toHaveLength(1);
      await setRule('REJECTED', 'tpl-reject', 'ASK', 200);
      // Read as never changed (null) while it has changed since: someone else's save.
      const stale = await put('hr', '/mail/rules/REJECTED', { templateId: 'tpl-reject', mode: 'ASK', updatedAt: null });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('mail.stale');
      await put('hr', '/mail/rules/NOPE', { templateId: null, mode: 'OFF' }).expect(400);
      await put('recruiter', '/mail/rules/REJECTED', { templateId: null, mode: 'OFF' }).expect(403);
      await put('taManager', '/mail/rules/REJECTED', { templateId: null, mode: 'OFF' }).expect(403);
      await get('taManager', '/mail/rules').expect(200);
      expect(await audit('mail_rule.updated', 'REJECTED')).not.toHaveLength(0);
    });

    it('keeps the sender and signature, and only reports whether sending is set up', async () => {
      const s = (await get('hr', '/mail/settings').expect(200)).body;
      expect(s.sending).toEqual({ configured: smtp, transport: smtp ? 'SMTP' : 'NONE', teamsLinks: false });
      await put('hr', '/mail/settings', { fromName: 'X', fromAddress: 'not-an-address', signature: '' }).expect(400);
      const saved = (
        await put('hr', '/mail/settings', {
          fromName: 'Global Surf IT Careers',
          fromAddress: 'careers@globalsurf.ae',
          signature: '',
          updatedAt: s.updatedAt ?? undefined,
        }).expect(200)
      ).body;
      expect(saved.saved).toBe(true);
      await put('hr', '/mail/settings', {
        fromName: 'Global Surf IT Careers',
        fromAddress: 'careers@globalsurf.ae',
        signature: '',
        updatedAt: '2020-01-01T00:00:00.000Z',
      }).expect(409);
      await get('recruiter', '/mail/settings').expect(403);
    });
  });

  describe('compose, outbox, log (BR-HIR-039…042, M1–M3)', () => {
    it('emails a candidate: fields filled by the server, CC checked, sent by the job', async () => {
      const { candidateId, appId, email } = await candidateOn();
      const subject = `Next steps ${tag()} for {{job.title}}`;
      const compose = (patch: object, who: Who = 'hr') =>
        post(who, `/candidates/${candidateId}/emails`, {
          subject,
          body: 'Hi {{candidate.firstName}},\n\nThanks — {{recruiter.name}}',
          ...patch,
        });
      expect((await compose({ body: 'On {{interview.date}}' }).expect(400)).body).toMatchObject({
        code: 'mail.missing_fields',
        details: { fields: ['interview.date'] },
      });
      expect((await compose({ body: '{{salary}}' }).expect(400)).body.code).toBe('mail.unknown_fields');
      await compose({
        cc: ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com', 'e@example.com', 'f@example.com'],
      }).expect(400);
      await compose({ cc: ['not an address'] }).expect(400);
      await compose({ applicationId: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a10' }).expect(400);

      const m = (await compose({ cc: ['Hiring.Manager@example.com'], templateId: 'tpl-discuss' }).expect(201)).body;
      expect(m).toMatchObject({
        status: delivered,
        trigger: 'MANUAL',
        to: { address: email },
        cc: ['hiring.manager@example.com'],
        template: { id: 'tpl-discuss', name: 'Offer discussion' },
        application: { id: appId, jobTitle: 'Network Engineer' },
      });
      expect(m.subject).toMatch(/^Next steps \w+ for Network Engineer$/);
      expect(m.body).toContain('Hi Priya');
      expect(m.body).not.toContain('{{');
      // The audit names who got a copy, so a copy sent where it should not go can be traced (M1).
      expect((await audit('mail.queued', m.id))[0].after).toMatchObject({
        cc: ['hiring.manager@example.com'],
        bcc: [],
      });
      if (smtp) {
        const sent = await mailpit(m.subject);
        expect(sent.Text).toContain('Hi Priya');
        expect(sent.Cc?.map((c) => c.Address)).toEqual(['hiring.manager@example.com']);
      } else {
        expect(m.errorCode).toBe('mail.not_configured');
      }

      // The recruiter works on this job; another recruiter's or an interviewer's view is a 404 / 403.
      await compose({}, 'recruiter').expect(201);
      await compose({}, 'teamLead').expect(403);
      await compose({}, 'employee').expect(403);
      const other = await candidateOn('taManager');
      await post('recruiter', `/candidates/${other.candidateId}/emails`, { subject: 's', body: 'b' }).expect(404);
    });

    it('a stage email in ASK mode waits as a draft; private links are masked and sent only in the email', async () => {
      const { appId, candidateId } = await candidateOn();
      const waitingBefore: number = (await get('recruiter', '/mail/outbox').expect(200)).body.total;
      const offerUrl = `https://hrms.example.com/offer/respond/${tag()}${tag()}`;
      const draft = await outbox.fromRule({
        key: 'OFFER_SENT',
        applicationId: appId,
        actor: { id: w.id.hr, label: 'HR' },
        links: { offer: offerUrl },
      });
      expect(draft).not.toBeNull();
      const d = (await get('recruiter', `/mail/messages/${draft!.id}`).expect(200)).body;
      expect(d).toMatchObject({ status: 'DRAFT', trigger: 'OFFER_SENT' });
      expect(d.body).toContain('[offer link]');
      expect(d.body).not.toContain(offerUrl);
      expect(d.missing).toEqual(['offer.joiningDate', 'offer.expiryDate']); // no offer on this application
      // Oldest first, at most 200; total counts every waiting email, so the new draft is counted even when the shared
      // e2e database holds more than 200 older ones.
      const waiting = (await get('recruiter', '/mail/outbox').expect(200)).body;
      expect(waiting.total).toBeGreaterThanOrEqual(waitingBefore + 1);
      expect(waiting.items.length).toBe(Math.min(waiting.total, 200));
      if (waiting.total <= 200) expect(waiting.items.map((x: { id: string }) => x.id)).toContain(d.id);

      // Others: the TA Manager has full access; another recruiter's job is a 404; no Candidates permission is a 403.
      const notMine = await candidateOn('taManager');
      const theirs = await outbox.fromRule({ key: 'SCREENING', applicationId: notMine.appId, actor: SYSTEM_ACTOR });
      await get('recruiter', `/mail/messages/${theirs!.id}`).expect(404);
      await post('recruiter', `/mail/messages/${theirs!.id}/skip`, {
        updatedAt: theirs!.updatedAt.toISOString(),
      }).expect(404);
      await get('teamLead', `/mail/messages/${d.id}`).expect(403);

      // Still holding {{…}}: refused until HR writes the missing text.
      expect(
        (await post('recruiter', `/mail/messages/${d.id}/send`, { updatedAt: d.updatedAt }).expect(400)).body.code,
      ).toBe('mail.missing_fields');
      const body = d.body.replace('{{offer.joiningDate}}', '1 Feb 2027').replace('{{offer.expiryDate}}', '20 Dec 2026');
      await post('recruiter', `/mail/messages/${d.id}/send`, { body, updatedAt: '2020-01-01T00:00:00.000Z' }).expect(
        409,
      );
      const sent = (
        await post('recruiter', `/mail/messages/${d.id}/send`, { body, updatedAt: d.updatedAt }).expect(200)
      ).body;
      expect(sent).toMatchObject({ status: delivered, missing: [], decidedBy: { id: w.id.recruiter } });
      expect(sent.body).toContain('[offer link]');
      await post('recruiter', `/mail/messages/${d.id}/skip`, { updatedAt: sent.updatedAt }).expect(409);
      if (smtp) {
        const mail = await mailpit(sent.subject);
        expect(mail.Text).toContain(offerUrl);
        expect(mail.HTML).toContain(`<a href="${offerUrl}">`);
      }
      expect(await audit('mail.approved', d.id)).toHaveLength(1);

      // The candidate's Emails card (scoped) and the full log (full access only).
      const card = (await get('recruiter', `/candidates/${candidateId}/emails`).expect(200)).body.items;
      expect(card.map((x: { id: string }) => x.id)).toContain(d.id);
      await get('recruiter', `/candidates/${notMine.candidateId}/emails`).expect(404);
      await get('employee', `/candidates/${candidateId}/emails`).expect(403);
      const log = (await get('hr', `/mail/messages?candidateId=${candidateId}&trigger=OFFER_SENT`).expect(200)).body;
      expect(log.items.map((x: { id: string }) => x.id)).toEqual([d.id]);
      expect((await get('recruiter', '/mail/messages').expect(403)).body.code).toBe('hiring.full_access_required');
      await get('hr', '/mail/messages?status=NOPE').expect(400);
    });

    it('skips a draft; a rule that is off makes nothing; AUTO sends at once', async () => {
      const { appId } = await candidateOn();
      const d = (await outbox.fromRule({ key: 'SCREENING', applicationId: appId, actor: SYSTEM_ACTOR }))!;
      await post('hr', `/mail/messages/${d.id}/skip`, { updatedAt: '2020-01-01T00:00:00.000Z' }).expect(409);
      const skipped = (
        await post('hr', `/mail/messages/${d.id}/skip`, { updatedAt: d.updatedAt.toISOString() }).expect(200)
      ).body;
      expect(skipped.status).toBe('SKIPPED');
      expect(await audit('mail.skipped', d.id)).toHaveLength(1);

      await setRule('SCREENING', 'tpl-shortlisted', 'OFF', 200);
      try {
        expect(await outbox.fromRule({ key: 'SCREENING', applicationId: appId, actor: SYSTEM_ACTOR })).toBeNull();
        await setRule('SCREENING', 'tpl-shortlisted', 'AUTO', 200);
        const auto = (await outbox.fromRule({ key: 'SCREENING', applicationId: appId, actor: SYSTEM_ACTOR }))!;
        expect((await get('hr', `/mail/messages/${auto.id}`).expect(200)).body.status).toBe(delivered);
      } finally {
        await setRule('SCREENING', 'tpl-shortlisted', 'ASK', 200);
      }
    });

    it('deletes emails older than 24 months (M3)', async () => {
      const { appId } = await candidateOn();
      const old = (await outbox.fromRule({ key: 'REJECTED', applicationId: appId, actor: SYSTEM_ACTOR }))!;
      await w.prisma.mailMessage.update({
        where: { id: old.id },
        data: { createdAt: new Date('2020-01-01T00:00:00Z') },
      });
      expect(await outbox.purge()).toBeGreaterThanOrEqual(1);
      expect(await w.prisma.mailMessage.findUnique({ where: { id: old.id } })).toBeNull();
    });

    it('waiting emails follow a recruiter change; queued, sent and other jobs’ emails do not (BR-HIR-074)', async () => {
      const onJob = async (jobId: string) =>
        (await post('hr', '/candidates', w.candidate({ jobId })).expect(201)).body.applications[0].id as string;
      const job = await w.job(true, 'taManager');
      const appId = await onJob(job.id);
      // One email per rule (a rule's waiting email may replace an earlier one), then the status under test.
      const make = async (
        key: 'SCREENING' | 'REJECTED' | 'TECHNICAL_INTERVIEW' | 'HR_INTERVIEW' | 'OFFER',
        on = appId,
      ) => {
        const m = (await outbox.fromRule({ key, applicationId: on, actor: SYSTEM_ACTOR }))!;
        const row = await w.prisma.mailMessage.findUniqueOrThrow({ where: { id: m.id } });
        expect(row.body).toContain('Dev TA Manager');
        return row;
      };
      const set = (id: string, data: object) => w.prisma.mailMessage.update({ where: { id }, data });
      const draft = await set((await make('SCREENING')).id, { status: 'DRAFT' });
      const failed = await set((await make('REJECTED')).id, { status: 'FAILED', errorCode: 'mail.error' });
      const queued = await set((await make('TECHNICAL_INTERVIEW')).id, { status: 'QUEUED' });
      const sent = await set((await make('HR_INTERVIEW')).id, { status: 'SENT', sentAt: new Date() });
      const unfilled = (await make('OFFER')).id;
      const empty = await set(unfilled, {
        status: 'DRAFT',
        body: (await w.prisma.mailMessage.findUniqueOrThrow({ where: { id: unfilled } })).body.replace(
          'Dev TA Manager',
          '{{recruiter.name}}',
        ),
        missing: ['recruiter.name'],
      });
      const other = await set((await make('SCREENING', await onJob((await w.job(true, 'taManager')).id))).id, {
        status: 'DRAFT',
      });

      await put('taManager', `/jobs/${job.id}/recruiter`, { recruiterId: w.id.recruiter }).expect(200);

      const now = async (id: string) => w.prisma.mailMessage.findUniqueOrThrow({ where: { id } });
      for (const m of [draft, failed]) {
        const after = await now(m.id);
        expect(after.body).toBe(m.body.replace('Dev TA Manager', 'Dev Recruiter'));
        expect(after.status).toBe(m.status);
      }
      const filled = await now(empty.id);
      expect(filled.body).toBe(empty.body.replace('{{recruiter.name}}', 'Dev Recruiter'));
      expect(filled.missing).toEqual([]);
      for (const m of [queued, sent, other]) expect((await now(m.id)).body).toBe(m.body);

      const [row] = await audit('job.recruiter_changed', job.id);
      expect(row.after).toEqual({ recruiterId: w.id.recruiter, waitingEmailsUpdated: 3 });
      // A new email uses the new recruiter, as before.
      const fresh = (await outbox.fromRule({ key: 'REJECTED', applicationId: appId, actor: SYSTEM_ACTOR }))!;
      expect((await now(fresh.id)).body).toContain('Dev Recruiter');
    });
  });

  describe('hiring actions make their emails (step 8c, BR-HIR-043)', () => {
    const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const message = async (id: string) => (await get('hr', `/mail/messages/${id}`).expect(200)).body;

    beforeAll(async () => {
      // The frontend's defaults, written explicitly: e2e runs share one database.
      for (const [key, tpl] of [
        ['SCREENING', 'tpl-shortlisted'],
        ['REJECTED', 'tpl-reject'],
        ['INTERVIEW_SCHEDULED', 'tpl-interview'],
        ['INTERVIEW_RESCHEDULED', 'tpl-resched'],
        ['OFFER_SENT', 'tpl-offer'],
      ] as const) {
        await setRule(key, tpl, 'ASK', 200);
      }
    });

    it('a move to a later stage or a rejection makes a draft; adding, moving back and reopening make none', async () => {
      const { candidateId, appId } = await candidateOn();
      expect((await get('hr', `/candidates/${candidateId}/emails`).expect(200)).body.items).toEqual([]);

      const moved = (await post('hr', `/applications/${appId}/move`, { stage: 'SCREENING' }).expect(200)).body;
      expect(moved.mail).toMatchObject({ key: 'SCREENING', status: 'DRAFT', missing: [] });
      const draft = await message(moved.mail.id);
      expect(draft).toMatchObject({ trigger: 'SCREENING', template: { id: 'tpl-shortlisted' } });
      expect(draft.body).toContain('Hi Priya');

      expect((await post('hr', `/applications/${appId}/move`, { stage: 'APPLIED' }).expect(200)).body.mail).toBeNull();
      const rejected = (
        await post('hr', `/applications/${appId}/exit`, { exit: 'REJECTED', reason: 'Skills mismatch' }).expect(200)
      ).body;
      expect(rejected.mail).toMatchObject({ key: 'REJECTED', status: 'DRAFT' });
      expect((await post('hr', `/applications/${appId}/reopen`).expect(200)).body.mail).toBeNull();
      // A plain read has no mail field.
      expect((await get('hr', `/applications/${appId}`).expect(200)).body.mail).toBeUndefined();
    });

    it('scheduling fills the invitation with the interview; a new time makes a "rescheduled" email', async () => {
      const { appId } = await candidateOn();
      const day = future(30);
      const i = (
        await post('hr', '/interviews', {
          applicationId: appId,
          round: 'TECHNICAL',
          date: day,
          time: '10:00',
          durationMin: 60,
          mode: 'TEAMS',
          panelIds: [w.id.teamLead],
          link: 'https://teams.microsoft.com/l/meetup-join/e2e',
        }).expect(201)
      ).body;
      // One email: the stage move that scheduling caused sends none of its own.
      expect(i.mail).toMatchObject({ key: 'INTERVIEW_SCHEDULED', status: 'DRAFT', missing: [] });
      const invite = await message(i.mail.id);
      expect(invite.body).toContain('Time: 10:00');
      expect(invite.body).toContain('Format: Microsoft Teams');
      expect(invite.body).toContain('https://teams.microsoft.com/l/meetup-join/e2e');

      const moved = (await put('hr', `/interviews/${i.id}`, { date: day, time: '15:30' }).expect(200)).body;
      expect(moved.mail).toMatchObject({ key: 'INTERVIEW_RESCHEDULED', status: 'DRAFT' });
      expect((await message(moved.mail.id)).body).toContain('New time: 15:30');
      // Same time again: nothing changed for the candidate, no email.
      expect(
        (await put('hr', `/interviews/${i.id}`, { date: day, time: '15:30' }).expect(200)).body.mail ?? null,
      ).toBeNull();
    });

    it('sending an offer makes the offer email with the link; sending again or withdrawing skips the waiting one', async () => {
      const { appId } = await candidateOn();
      await post('hr', `/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
      await post('hr', `/applications/${appId}/documents/waive`, { reason: 'Internal move' }).expect(200);
      const offer = (
        await post('hr', `/applications/${appId}/offer`, {
          lines: [{ label: 'Basic', amount: '9000' }],
          joiningDate: future(40),
          probationMonths: 6,
          expiryDate: future(7),
        }).expect(201)
      ).body;
      await post('hr', `/offers/${offer.id}/letter`).expect(200);

      const first = (await post('hr', `/offers/${offer.id}/send`).expect(200)).body;
      expect(first.mail).toMatchObject({ key: 'OFFER_SENT', status: 'DRAFT', missing: [] });
      const d1 = await message(first.mail.id);
      expect(d1.body).toContain('[offer link]');
      expect(d1.body).not.toContain(first.linkUrl);

      const again = (await post('hr', `/offers/${offer.id}/send`).expect(200)).body;
      expect(again.linkUrl).not.toBe(first.linkUrl);
      expect(await message(first.mail.id)).toMatchObject({ status: 'SKIPPED', errorCode: 'mail.superseded' });
      expect(await audit('mail.superseded', first.mail.id)).toHaveLength(1);

      // HR sends the current one: the candidate gets the new link, never the old one.
      const d2 = await message(again.mail.id);
      // The private link goes to the candidate alone: no copy to anyone else (security check M1).
      for (const copy of [{ bcc: ['someone@example.com'] }, { cc: ['someone@example.com'] }]) {
        const refused = await post('hr', `/mail/messages/${d2.id}/send`, { updatedAt: d2.updatedAt, ...copy }).expect(
          400,
        );
        expect(refused.body.code).toBe('mail.private_link_copies');
      }
      expect(await message(d2.id)).toMatchObject({ status: 'DRAFT', cc: [], bcc: [] });
      const sent = (await post('hr', `/mail/messages/${d2.id}/send`, { updatedAt: d2.updatedAt }).expect(200)).body;
      expect(sent.status).toBe(delivered);
      if (smtp) {
        const mail = await mailpit(sent.subject);
        expect(mail.Text).toContain(again.linkUrl);
        expect(mail.Text).not.toContain(first.linkUrl);
      }

      // Withdrawing the link skips an offer email still waiting.
      const third = (await post('hr', `/offers/${offer.id}/send`).expect(200)).body;
      await post('hr', `/offers/${offer.id}/withdraw-link`).expect(200);
      expect(await message(third.mail.id)).toMatchObject({ status: 'SKIPPED', errorCode: 'mail.superseded' });
    });

    it('a stage email that is off makes nothing, and the action still succeeds', async () => {
      const { appId } = await candidateOn();
      await setRule('SCREENING', 'tpl-shortlisted', 'OFF', 200);
      try {
        expect(
          (await post('hr', `/applications/${appId}/move`, { stage: 'SCREENING' }).expect(200)).body.mail,
        ).toBeNull();
      } finally {
        await setRule('SCREENING', 'tpl-shortlisted', 'ASK', 200);
      }
    });
  });
});
