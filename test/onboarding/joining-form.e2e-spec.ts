import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { mailDate } from '../../src/modules/hiring/domain/mail-values.js';
import { createTestApp, ORIGIN } from '../app.js';
import { PDF } from '../files.js';
import { hiringWorld, type Who } from '../hiring/hiring-fixtures.js';
import { acceptedOffer, future, joinerAnswers } from './onboarding-fixtures.js';

/* The joining form (O2, BR-ONB-002/003/004/022/023): HR makes a private link, the joiner fills in their own details
   without signing in, HR fills the case from the submitted answers. The token travels in X-Joining-Token, only its
   hash is stored, and every dead link is the same 404. e2e runs share one database, so tests make their own cases.
   The joiner's papers (BR-ONB-025) are in joining-form-documents.e2e-spec.ts. */
describe('Onboarding joining form', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;

  const base = '/api/onboarding';
  const get = async (who: Who, id: string) => (await w.as[who].get(`${base}/${id}`).expect(200)).body;
  const post = (who: Who, path: string, body?: object) =>
    w.as[who].post(`${base}${path}`).set('Origin', ORIGIN).send(body);
  const byHand = async (name = 'Zayd Rahman') => (await post('hr', '', { locationId: 'Dubai', name }).expect(201)).body;
  const makeLink = (who: Who, id: string, dueDate = future(5)) => post(who, `/${id}/joining-form`, { dueDate });
  const tokenOf = (linkUrl: string) => linkUrl.split('/onboarding/form/')[1] as string;

  const pub = () => request(app.getHttpServer());
  const open = (token?: string) => {
    const r = pub().get('/api/public/joining-form');
    return token === undefined ? r : r.set('X-Joining-Token', token);
  };
  const save = (token: string, body: object) =>
    pub().put('/api/public/joining-form').set('Origin', ORIGIN).set('X-Joining-Token', token).send(body);
  const submit = (token: string, body: object = {}) =>
    pub().post('/api/public/joining-form/submit').set('Origin', ORIGIN).set('X-Joining-Token', token).send(body);

  const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const attach = (token: string, slot: string, name = 'scan.pdf', bytes = PDF, type = 'application/pdf') =>
    pub()
      .post(`/api/public/joining-form/documents/${slot}`)
      .set('Origin', ORIGIN)
      .set('X-Joining-Token', token)
      .attach('file', bytes, { filename: name, contentType: type });
  /** The one paper the form needs before it is sent (BR-ONB-022). */
  const photo = (token: string) => attach(token, 'passport-photo', 'me.png', PNG, 'image/png').expect(200);

  /** Everything a UAE joiner must give, correctly (mobiles typed the way people do). */
  const complete = joinerAnswers;

  /** A hand-started Dubai case with a link; returns the case and the token. */
  async function caseWithLink() {
    const c = await byHand();
    const res = (await makeLink('hr', c.id).expect(201)).body;
    return { c: res.onboarding, token: tokenOf(res.linkUrl), res };
  }

  const formRow = (onboardingId: string) => w.prisma.joiningForm.findUniqueOrThrow({ where: { onboardingId } });

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('HR makes the link (BR-ONB-002, BR-ONB-004)', () => {
    it('returns the link once; the case shows the form SENT and the history says so', async () => {
      const { c, res } = await caseWithLink();
      expect(res.linkUrl).toMatch(new RegExp(`^${ORIGIN}/onboarding/form/[A-Za-z0-9_-]{43}$`));
      expect(res.mail).toBeNull(); // no email asked for: just the link
      expect(c.joiningForm).toMatchObject({
        status: 'SENT',
        dueDate: future(5),
        lastDay: future(12),
        linkWorks: true,
        sentBy: { name: expect.any(String) },
        openedAt: null,
        submittedAt: null,
      });
      expect(c.viewer).toMatchObject({ sendJoiningForm: true, importJoiningForm: false });
      expect(c.history.at(-1)).toMatchObject({ action: 'joining_form_sent', note: expect.stringMatching(/Link made/) });
      // Only the hash is stored; the link is not in the case response or the list.
      expect(JSON.stringify(await get('hr', c.id))).not.toContain(tokenOf(res.linkUrl));
      const list = (await w.as.hr.get(`${base}?q=${c.code}`).expect(200)).body.items;
      expect(list.find((r: { id: string }) => r.id === c.id).joiningFormStatus).toBe('SENT');
      expect((await formRow(c.id)).tokenHash).not.toContain(tokenOf(res.linkUrl));
    });

    it('the due date is today or later and never after the joining date; the last day stops at the joining date', async () => {
      const hand = await byHand();
      expect((await makeLink('hr', hand.id, future(-1)).expect(400)).body.code).toBe('joining_form.due_date');
      expect((await makeLink('hr', hand.id, '2027-02-30').expect(400)).body.code).toBe('request.invalid');

      const offer = await acceptedOffer(w);
      const c = (await post('hr', '', { offerId: offer.offerId }).expect(201)).body; // joins in 20 days
      expect((await makeLink('hr', c.id, future(21)).expect(400)).body.code).toBe('joining_form.due_date');
      const res = (await makeLink('hr', c.id, future(18)).expect(201)).body;
      expect(res.onboarding.joiningForm).toMatchObject({ dueDate: future(18), lastDay: future(20) });
      // From an offer the joiner's email is already filled in for them.
      const page = (await open(tokenOf(res.linkUrl)).expect(200)).body;
      expect(page.answers.personal.personalEmail).toMatch(/^priya\..+@example\.com$/);
      expect(page).toMatchObject({ name: 'Priya Nair', joiningDate: future(20), company: 'GS IT' });
      expect(page.jobTitle).toEqual(expect.any(String));
    });

    it('needs Onboarding → Edit: Employee, Team Lead and Recruiter are refused', async () => {
      const c = await byHand();
      for (const who of ['employee', 'teamLead', 'recruiter'] as const) {
        await makeLink(who, c.id).expect(403);
        await post(who, `/${c.id}/joining-form/revoke`).expect(403);
        await post(who, `/${c.id}/joining-form/import`, { updatedAt: c.updatedAt }).expect(403);
      }
      // Office Admin has Onboarding → Edit but not Identity & bank: the link's page would show those answers.
      expect((await makeLink('officeAdmin', c.id).expect(403)).body.code).toBe('onboarding.identity_bank_required');
      expect((await get('officeAdmin', c.id)).viewer.sendJoiningForm).toBe(false);
      await makeLink('hr', '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a10').expect(404);
      await w.as.hr
        .post(`${base}/${c.id}/joining-form`)
        .send({ dueDate: future(5) })
        .expect(403);
    });
  });

  describe('the joiner’s page (BR-ONB-003)', () => {
    it('opens with the token; the first open marks it OPENED, every open is audited', async () => {
      const { c, token } = await caseWithLink();
      const page = (await open(token).expect(200)).body;
      expect(page).toMatchObject({
        status: 'OPEN',
        name: 'Zayd Rahman',
        dueDate: future(5),
        joiningDate: null,
        location: { template: 'UAE', phoneCode: '+971', phoneDigits: 9 },
        answers: { personal: {}, identity: {}, bank: {}, emergency: [], declared: false },
        saved: { passportNumber: false, accountNumber: false },
      });
      await open(token).expect(200);
      const seen = await get('hr', c.id);
      expect(seen.joiningForm).toMatchObject({ status: 'OPENED', openedAt: expect.any(String) });
      expect(seen.history.filter((e: { action: string }) => e.action === 'joining_form_opened')).toHaveLength(1);
      const audits = await w.prisma.auditLog.count({
        where: { entityId: c.id, action: 'onboarding.joining_form_viewed' },
      });
      expect(audits).toBe(2);
    });

    it('every bad token is the same 404', async () => {
      for (const t of [undefined, 'short', randomBytes(32).toString('base64url')]) {
        const res = await open(t).expect(404);
        expect(res.body.code).toBe('joining_form.invalid');
      }
    });

    it('saves sections; secrets are sealed and never sent back, not even masked', async () => {
      const { c, token } = await caseWithLink();
      await save(token, {
        personal: { dob: '1995-04-12', nationality: 'India' },
        identity: { passportName: 'Zayd Rahman', passportNumber: 'n123 4567' },
      }).expect(204);
      const page = (await open(token).expect(200)).body;
      expect(page.answers.personal).toEqual({ dob: '1995-04-12', nationality: 'India' });
      expect(page.answers.identity).toEqual({ passportName: 'Zayd Rahman' });
      expect(page.saved).toMatchObject({ passportNumber: true, emiratesId: false });
      expect(JSON.stringify(page)).not.toMatch(/1234567/);
      const stored = (await formRow(c.id)).answers as { identity: { passportNumber: string } };
      expect(stored.identity.passportNumber).not.toMatch(/1234567/);

      // A secret left out keeps its value; "" clears it.
      await save(token, { identity: { passportName: 'Zayd A Rahman' } }).expect(204);
      expect((await open(token).expect(200)).body.saved.passportNumber).toBe(true);
      await save(token, { identity: { passportNumber: '' } }).expect(204);
      expect((await open(token).expect(200)).body.saved.passportNumber).toBe(false);

      // Only the joiner's fields: no name, no employment, no salary.
      await save(token, { personal: { fullName: 'Someone Else' } }).expect(400);
      await save(token, { employment: { companyId: 'x' } }).expect(400);
      // Writes need the HRMS origin.
      await pub().put('/api/public/joining-form').set('X-Joining-Token', token).send({}).expect(403);
      // Audited by section name only.
      const audit = await w.prisma.auditLog.findFirstOrThrow({
        where: { entityId: c.id, action: 'onboarding.joining_form_saved' },
        orderBy: { at: 'asc' },
      });
      expect(audit.after).toEqual({ sections: ['personal', 'identity'] });
      expect(audit.ip).toBeTruthy();
    });

    it('submit checks the joiner’s required fields (BR-ONB-022); what was sent is kept even when refused', async () => {
      const { token } = await caseWithLink();
      const res = await submit(token, { personal: { dob: '1995-04-12' } }).expect(400);
      expect(res.body.code).toBe('joining_form.incomplete');
      const fields = res.body.details.problems.map((p: { field: string }) => p.field);
      expect(fields).toEqual(
        expect.arrayContaining([
          'personal.personalMobile',
          'identity.passportNumber',
          'bank.accountNumber',
          'declared',
        ]),
      );
      expect(fields).not.toContain('personal.dob');
      expect((await open(token).expect(200)).body.answers.personal.dob).toBe('1995-04-12');

      expect(fields).toContain('documents.passport-photo');

      await photo(token);
      const bad = { ...complete('bad'), bank: { bankName: 'X', accountName: 'Y', accountNumber: 'AE000000' } };
      const res2 = await submit(token, bad).expect(400);
      expect(res2.body.details.problems).toEqual([
        { field: 'bank.accountNumber', message: expect.stringMatching(/IBAN/) },
      ]);
    });
  });

  describe('submitted, then HR fills the case (BR-ONB-023)', () => {
    it('submit closes the form for the joiner; HR imports what they gave', async () => {
      const { c, token } = await caseWithLink();
      const tag = randomBytes(4).toString('hex');
      await photo(token);
      await submit(token, complete(tag)).expect(204);

      const thanks = (await open(token).expect(200)).body;
      expect(thanks).toMatchObject({ status: 'SUBMITTED', submittedAt: expect.any(String), answers: { personal: {} } });
      expect(thanks.documents).toEqual([]);
      expect((await save(token, { declared: true }).expect(409)).body.code).toBe('joining_form.submitted');
      expect((await submit(token).expect(409)).body.code).toBe('joining_form.submitted');
      expect((await makeLink('hr', c.id).expect(409)).body.code).toBe('joining_form.submitted');

      const before = await get('hr', c.id);
      expect(before.joiningForm.status).toBe('SUBMITTED');
      expect(before.viewer).toMatchObject({ sendJoiningForm: false, importJoiningForm: true });
      expect(before.history.at(-1)).toMatchObject({ action: 'joining_form_submitted', by: 'Joiner (joining form)' });

      // Office Admin has Onboarding but not Identity & bank.
      expect((await get('officeAdmin', c.id)).viewer.importJoiningForm).toBe(false);
      expect(
        (await post('officeAdmin', `/${c.id}/joining-form/import`, { updatedAt: before.updatedAt }).expect(403)).body
          .code,
      ).toBe('onboarding.identity_bank_required');
      expect(
        (await post('hr', `/${c.id}/joining-form/import`, { updatedAt: '2020-01-01T00:00:00.000Z' }).expect(409)).body
          .code,
      ).toBe('onboarding.changed');

      const after = (await post('hr', `/${c.id}/joining-form/import`, { updatedAt: before.updatedAt }).expect(200))
        .body;
      expect(after.personal).toMatchObject({
        fullName: 'Zayd Rahman',
        personalMobile: '501234567',
        personalEmail: `zayd.${tag}@example.com`,
        dob: '1995-04-12',
        nationality: 'India',
      });
      expect(after.identity.passportNumber).toBe('••••4567');
      expect(after.bank.accountNumber).toMatch(/^•+\d{4}$/);
      expect(after.emergency).toEqual([
        { group: 'Local Emergency Contact (UAE)', name: 'Amina Rahman', relationship: 'Sister', mobile: '559876543' },
      ]);
      expect(after.education).toHaveLength(1);
      expect(after.joiningForm.importedAt).toEqual(expect.any(String));
      expect(after.history.at(-1)).toMatchObject({
        action: 'joining_form_imported',
        note: 'Steps: personal, identity, bank, emergency, education',
      });
      // The audit row names the sections, never a value.
      const audit = await w.prisma.auditLog.findFirstOrThrow({
        where: { entityId: c.id, action: 'onboarding.joining_form_imported' },
      });
      expect(audit.after).toEqual({ sections: ['personal', 'identity', 'bank', 'emergency', 'education'] });
      expect(JSON.stringify([audit.before, audit.after])).not.toMatch(/1995-04-12|N1234567|Amina/);
    });

    it('import needs a submitted form', async () => {
      const { c } = await caseWithLink();
      const res = await post('hr', `/${c.id}/joining-form/import`, { updatedAt: c.updatedAt }).expect(409);
      expect(res.body.code).toBe('joining_form.not_submitted');
    });
  });

  describe('replacing, stopping and closing the link', () => {
    it('a new link replaces the old one and keeps the answers', async () => {
      const { c, token } = await caseWithLink();
      await save(token, { identity: { passportNumber: 'N7654321' } }).expect(204);
      const again = (await makeLink('hr', c.id, future(7)).expect(201)).body;
      const fresh = tokenOf(again.linkUrl);
      expect(fresh).not.toBe(token);
      await open(token).expect(404);
      await save(token, { declared: true }).expect(404);
      expect((await open(fresh).expect(200)).body.saved.passportNumber).toBe(true);
      expect(again.onboarding.joiningForm).toMatchObject({ status: 'SENT', dueDate: future(7) });
      expect(again.onboarding.history.at(-1).note).toMatch(/New link/);
    });

    it('HR can stop a working link; a new one works again', async () => {
      const { c, token } = await caseWithLink();
      const stopped = (await post('hr', `/${c.id}/joining-form/revoke`).expect(200)).body;
      expect(stopped.joiningForm).toMatchObject({ status: 'REVOKED', linkWorks: false });
      await open(token).expect(404);
      expect((await post('hr', `/${c.id}/joining-form/revoke`).expect(409)).body.code).toBe('joining_form.not_open');
      const again = (await makeLink('hr', c.id).expect(201)).body;
      await open(tokenOf(again.linkUrl)).expect(200);
    });

    it('the link stops after its last day', async () => {
      const { c, token } = await caseWithLink();
      await w.prisma.joiningForm.update({
        where: { onboardingId: c.id },
        data: { dueDate: new Date(`${future(-9)}T00:00:00Z`), lastDay: new Date(`${future(-2)}T00:00:00Z`) },
      });
      await open(token).expect(404);
      expect((await get('hr', c.id)).joiningForm.linkWorks).toBe(false);
    });

    it('discarding the case stops the link and wipes the answers', async () => {
      const { c, token } = await caseWithLink();
      await save(token, { personal: { dob: '1995-04-12' } }).expect(204);
      await w.as.hr
        .delete(`${base}/${c.id}?updatedAt=${encodeURIComponent(c.updatedAt)}`)
        .set('Origin', ORIGIN)
        .expect(204);
      await open(token).expect(404);
      const row = await formRow(c.id);
      expect(row).toMatchObject({ status: 'REVOKED', answers: {} });
    });

    it('the candidate backing out (offer acceptance withdrawn) stops the link too', async () => {
      const offer = await acceptedOffer(w);
      const c = (await post('hr', '', { offerId: offer.offerId }).expect(201)).body;
      const token = tokenOf((await makeLink('hr', c.id).expect(201)).body.linkUrl);
      await w
        .send('hr', 'post', `/offers/${offer.offerId}/withdraw-acceptance`, { reason: 'Counter-offer' })
        .expect(200);
      await open(token).expect(404);
      expect(await formRow(c.id)).toMatchObject({ status: 'REVOKED', answers: {} });
    });
  });

  describe('the joining email (BR-ONB-024)', () => {
    const message = (id: string) => w.prisma.mailMessage.findUniqueOrThrow({ where: { id } });
    const emailLink = (who: Who, id: string, dueDate = future(5)) =>
      post(who, `/${id}/joining-form`, { dueDate, email: true });

    /** A case started from a freshly accepted offer, and that offer's candidate. */
    async function offerCase() {
      const offer = await acceptedOffer(w);
      const c = (await post('hr', '', { offerId: offer.offerId }).expect(201)).body;
      const { application } = await w.prisma.offer.findUniqueOrThrow({
        where: { id: offer.offerId },
        select: { application: { select: { id: true, candidate: { select: { id: true, email: true } } } } },
      });
      return { c, offer, applicationId: application.id, candidate: application.candidate };
    }

    it('makes a Joining form draft for the candidate alone: link masked, dates and list filled; HR sends it', async () => {
      const { c, applicationId, candidate } = await offerCase();
      const res = (await emailLink('hr', c.id).expect(201)).body;
      expect(res.mail).toMatchObject({ id: expect.any(String), key: 'JOINING_FORM', status: 'DRAFT' });
      expect(res.mail.missing.filter((f: string) => f.startsWith('onboarding.') || f.startsWith('offer.'))).toEqual([]);
      const m = await message(res.mail.id);
      expect(m).toMatchObject({
        trigger: 'JOINING_FORM',
        templateId: 'tpl-joining',
        applicationId,
        toAddress: candidate.email,
        cc: [],
        bcc: [],
      });
      expect(m.body).toContain('[joining form link]');
      expect(m.body).not.toContain(tokenOf(res.linkUrl));
      expect(m.linksCipher).not.toBeNull();
      expect(m.body).toContain(mailDate(future(5)));
      expect(m.body).toContain(mailDate(future(20))); // the offer's joining date
      expect(m.body).toMatch(/- Your bank account details: bank name and IBAN/); // a Dubai case
      expect(m.body).toMatch(/- A passport size photo \(JPG or PNG\)/); // the form takes papers (BR-ONB-025)
      // Logged in the candidate's emails, where the hiring screens open it.
      const emails = (await w.as.hr.get(`/api/hiring/candidates/${candidate.id}/emails`).expect(200)).body.items;
      expect(emails.map((e: { id: string }) => e.id)).toContain(m.id);

      // HR sends the draft (filling anything the template could not); the link goes out, never stays stored.
      const body = m.body.replace(/\{\{[^}]+\}\}/g, 'HR');
      const subject = m.subject.replace(/\{\{[^}]+\}\}/g, 'HR');
      const sent = (
        await w.as.hr
          .post(`/api/hiring/mail/messages/${m.id}/send`)
          .set('Origin', ORIGIN)
          .send({ updatedAt: m.updatedAt.toISOString(), subject, body })
          .expect(200)
      ).body;
      expect(['QUEUED', 'SENT', 'FAILED']).toContain(sent.status);
    });

    it('a new link skips the waiting email, with or without a new one', async () => {
      const { c } = await offerCase();
      const first = (await emailLink('hr', c.id).expect(201)).body.mail;
      const second = (await emailLink('hr', c.id, future(6)).expect(201)).body.mail;
      expect(await message(first.id)).toMatchObject({
        status: 'SKIPPED',
        errorCode: 'mail.superseded',
        linksCipher: null,
      });
      expect(second).toMatchObject({ status: 'DRAFT' });
      const plain = (await makeLink('hr', c.id, future(7)).expect(201)).body;
      expect(plain.mail).toBeNull();
      expect(await message(second.id)).toMatchObject({ status: 'SKIPPED', errorCode: 'mail.superseded' });
    });

    it('stopping the link, discarding the case or withdrawing the acceptance skips the waiting email', async () => {
      const stopped = await offerCase();
      const a = (await emailLink('hr', stopped.c.id).expect(201)).body.mail;
      await post('hr', `/${stopped.c.id}/joining-form/revoke`).expect(200);
      expect(await message(a.id)).toMatchObject({ status: 'SKIPPED', errorCode: 'mail.superseded' });

      const discarded = await offerCase();
      const b = (await emailLink('hr', discarded.c.id).expect(201)).body;
      await w.as.hr
        .delete(`${base}/${discarded.c.id}?updatedAt=${encodeURIComponent(b.onboarding.updatedAt)}`)
        .set('Origin', ORIGIN)
        .expect(204);
      expect(await message(b.mail.id)).toMatchObject({ status: 'SKIPPED', errorCode: 'mail.superseded' });

      const withdrawn = await offerCase();
      const d = (await emailLink('hr', withdrawn.c.id).expect(201)).body.mail;
      await w
        .send('hr', 'post', `/offers/${withdrawn.offer.offerId}/withdraw-acceptance`, { reason: 'Counter-offer' })
        .expect(200);
      expect(await message(d.id)).toMatchObject({ status: 'SKIPPED', errorCode: 'mail.superseded' });
    });

    it('a case started by hand cannot email the form: 400, and no link is made', async () => {
      const c = await byHand('Noor Haddad');
      expect((await emailLink('hr', c.id).expect(400)).body.code).toBe('joining_form.email_needs_offer');
      expect(await w.prisma.joiningForm.findUnique({ where: { onboardingId: c.id } })).toBeNull();
      // email must be a boolean (whitelisted DTO).
      expect(
        (await post('hr', `/${c.id}/joining-form`, { dueDate: future(5), email: 'yes' }).expect(400)).body.code,
      ).toBe('request.invalid');
    });
  });
});
