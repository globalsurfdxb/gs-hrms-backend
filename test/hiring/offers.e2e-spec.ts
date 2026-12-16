import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN } from '../app.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* Pre-offer documents (step 5a-i, BR-HIR-023…025) and offers (step 5, BR-HIR-011…013, 016, 027, 028). Jobs come from
   the fixture: Dubai, two positions, budget AED 9,000–12,000 a month, hiring manager GS-058 (Team Lead). */
describe('Pre-offer documents and offers API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  const get = (who: Who, path: string) => w.as[who].get(`/api/hiring${path}`);
  const post = (who: Who, path: string, body?: object) => w.send(who, 'post', path, body);
  const move = (appId: string, stage: string) => post('hr', `/applications/${appId}/move`, { stage }).expect(200);
  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items;

  const offerBody = (patch: Record<string, unknown> = {}) => ({
    lines: [
      { label: 'Basic', amount: '9000' },
      { label: 'Housing', amount: '2500' },
      { label: 'Transport', amount: '1500' },
    ],
    joiningDate: future(40),
    probationMonths: 6,
    expiryDate: future(7),
    ...patch,
  });

  /** A candidate on a job, at the given stage. */
  async function candidateAt(stage: string, job?: { id: string }, name = 'Priya Nair') {
    const j = job ?? (await w.job());
    const c = (await post('hr', '/candidates', w.candidate({ jobId: j.id, name })).expect(201)).body;
    const appId = c.applications[0].id as string;
    if (stage !== 'APPLIED') await move(appId, stage);
    return { job: j, appId, candidate: c };
  }

  /** At Offer with the document check waived — ready for an offer. */
  async function ready(job?: { id: string }, name?: string) {
    const x = await candidateAt('OFFER', job, name);
    await post('hr', `/applications/${x.appId}/documents/waive`, { reason: 'Internal move' }).expect(200);
    return x;
  }

  /** A SENT offer. */
  async function sent(job?: { id: string }, name?: string) {
    const x = await ready(job, name);
    const offer = (await post('hr', `/applications/${x.appId}/offer`, offerBody()).expect(201)).body;
    await post('hr', `/offers/${offer.id}/letter`).expect(200);
    await post('hr', `/offers/${offer.id}/send`).expect(200);
    return { ...x, offerId: offer.id as string, code: offer.code as string };
  }

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });
  afterAll(() => app.close());

  describe('pre-offer documents (BR-HIR-023…025)', () => {
    it('requests the country checklist at HR interview, asks again with a new date, and audits', async () => {
      const { appId } = await candidateAt('SCREENING');
      const none = (await get('hr', `/applications/${appId}/documents`).expect(200)).body;
      expect(none).toMatchObject({ applicationId: appId, request: null, cleared: false });
      expect(none.checklist.map((i: { key: string }) => i.key)).toEqual([
        'passport',
        'education',
        'experience',
        'payslips',
        'visa',
        'resignation',
      ]);
      expect(none.viewer).toMatchObject({ canRequest: false, canWaive: false, canReopen: false });
      expect((await post('hr', `/applications/${appId}/documents`, {}).expect(409)).body.code).toBe(
        'documents.wrong_stage',
      );

      await move(appId, 'HR_INTERVIEW');
      const first = (await post('hr', `/applications/${appId}/documents`, {}).expect(200)).body;
      expect(first.request).toMatchObject({ status: 'REQUESTED', dueDate: future(5), waived: null });
      expect(first.request.items).toHaveLength(6);
      expect(first.request.items[0]).toMatchObject({ key: 'passport', required: true, status: 'PENDING' });
      expect(first.viewer).toMatchObject({ canRequest: true, canWaive: true, canReopen: false });

      const again = (await post('hr', `/applications/${appId}/documents`, { dueDate: future(9) }).expect(200)).body;
      expect(again.request).toMatchObject({ id: first.request.id, dueDate: future(9) });
      expect(
        (await post('hr', `/applications/${appId}/documents`, { dueDate: '2020-01-01' }).expect(400)).body.code,
      ).toBe('documents.due_in_past');
      expect(await audit('doc_request.requested_again', first.request.id)).toHaveLength(1);
    });

    it('gates the offer until waived; waive needs a reason; reopen puts it back', async () => {
      const { appId } = await candidateAt('OFFER');
      expect((await post('hr', `/applications/${appId}/offer`, offerBody()).expect(409)).body.code).toBe(
        'offer.documents_not_cleared',
      );
      expect((await post('hr', `/applications/${appId}/documents/waive`, { reason: '  ' }).expect(400)).body.code).toBe(
        'documents.reason_required',
      );
      // No request yet: waiving makes one.
      const waived = (
        await post('hr', `/applications/${appId}/documents/waive`, { reason: 'Internal move' }).expect(200)
      ).body;
      expect(waived).toMatchObject({
        cleared: true,
        request: { status: 'WAIVED', waived: { reason: 'Internal move' } },
      });
      expect(waived.viewer).toMatchObject({ canRequest: false, canWaive: false, canReopen: true });
      expect((await post('hr', `/applications/${appId}/documents/waive`, { reason: 'x' }).expect(409)).body.code).toBe(
        'documents.not_open',
      );
      expect(await audit('doc_request.waived', waived.request.id)).toHaveLength(1);

      const reopened = (await post('hr', `/applications/${appId}/documents/reopen`).expect(200)).body;
      expect(reopened).toMatchObject({ cleared: false, request: { status: 'REQUESTED', waived: null } });
      expect((await post('hr', `/applications/${appId}/documents/reopen`).expect(409)).body.code).toBe(
        'documents.not_reopenable',
      );

      await post('hr', `/applications/${appId}/documents/waive`, { reason: 'Internal move' }).expect(200);
      await post('hr', `/applications/${appId}/offer`, offerBody()).expect(201);
      // Once an offer exists, the check it relied on cannot be reopened.
      expect((await post('hr', `/applications/${appId}/documents/reopen`).expect(409)).body.code).toBe(
        'documents.offer_exists',
      );
    });
  });

  describe('offers (BR-HIR-011…013, 027, 028)', () => {
    it('creates a draft, prepares the letter on the server, sends, and HR records the acceptance', async () => {
      const { appId, job, candidate } = await ready();
      const created = (await post('hr', `/applications/${appId}/offer`, offerBody()).expect(201)).body;
      expect(created).toMatchObject({
        status: 'DRAFT',
        candidate: { id: candidate.id },
        job: { id: job.id },
        location: { id: 'Dubai' },
        company: { name: 'GS IT' },
        currency: 'AED',
        payPeriod: 'MONTH',
        total: { amount: '13000.00', currency: 'AED' },
        overBudget: true,
        letterPrepared: false,
        viewer: { actions: ['PREPARE_LETTER'], canSeeSalary: true },
      });
      expect(created.code).toMatch(/^OFF-\d{4,}$/);
      expect(created.lines[0]).toEqual({ label: 'Basic', amount: '9000.00' });
      expect((await post('hr', `/applications/${appId}/offer`, offerBody()).expect(409)).body.code).toBe(
        'offer.exists',
      );
      expect((await post('hr', `/offers/${created.id}/send`).expect(400)).body.code).toBe('offer.letter_required');

      // e2e runs share one database and template versions are never deleted: put GS IT's Dubai slot and the Dubai slot
      // back to the built-in letter first (409 letter_template.not_custom = already there).
      for (const q of [`locationId=Dubai&companyId=${created.company.id}`, 'locationId=Dubai']) {
        const res = await w.as.hr.delete(`/api/hiring/letter-templates?${q}`).set('Origin', ORIGIN);
        expect([200, 409]).toContain(res.status);
      }
      const letter = (await post('hr', `/offers/${created.id}/letter`).expect(200)).body;
      expect(letter).toMatchObject({ letterPrepared: true, letterTemplate: 'BUILT_IN:UAE' });
      expect(letter.letterHtml).toContain('Dear Priya,');
      expect(letter.letterHtml).toContain('AED 13,000 per month');
      expect(letter.letterHtml).toContain('Global Surf IT LLC');
      expect(letter.letterHtml).not.toContain('{{');

      const out = (await post('hr', `/offers/${created.id}/send`).expect(200)).body;
      expect(out).toMatchObject({
        status: 'SENT',
        viewer: { actions: ['SEND', 'WITHDRAW_LINK', 'RECORD_RESPONSE', 'EXTEND'] },
      });
      // BR-HIR-009: a SENT offer blocks taking the candidate out or moving them back.
      expect(
        (await post('hr', `/applications/${appId}/exit`, { exit: 'WITHDRAWN', reason: 'x' }).expect(409)).body.code,
      ).toBe('application.offer_out');
      expect((await post('hr', `/offers/${created.id}/letter`).expect(409)).body.code).toBe('offer.letter_locked');

      const accepted = (
        await post('hr', `/offers/${created.id}/response`, { decision: 'ACCEPTED', note: 'Confirmed by phone' }).expect(
          200,
        )
      ).body;
      expect(accepted).toMatchObject({
        status: 'ACCEPTED',
        respondedVia: 'HR',
        responseNote: 'Confirmed by phone',
        application: { stage: 'HIRED', exit: null },
        viewer: { actions: ['WITHDRAW_ACCEPTANCE'] },
      });
      expect(accepted.events.map((e: { text: string }) => e.text)).toEqual([
        `Offer ${created.code} created`,
        expect.stringMatching(/^Letter prepared by /),
        expect.stringMatching(/^Sent to the candidate by /),
        expect.stringMatching(/^Accepted recorded by /),
      ]);
      const j = (await get('hr', `/jobs/${job.id}`).expect(200)).body;
      expect(j).toMatchObject({ status: 'OPEN', filled: 1 });
      expect(j.history.at(-1).text).toBe(`Priya Nair accepted ${created.code}: 1 of 2 positions filled`);
      expect((await post('hr', `/offers/${created.id}/response`, { decision: 'DECLINED' }).expect(409)).body.code).toBe(
        'offer.not_sent',
      );

      // Audit: no amounts (Q8); views of the salary are audited.
      const rows = await audit('offer.created', created.id);
      expect(rows[0]).toMatchObject({ module: 'Hiring', after: { status: 'DRAFT', lines: 3, overBudget: true } });
      expect(JSON.stringify(rows)).not.toContain('9000');
      await get('hr', `/offers/${created.id}`).expect(200);
      expect(await audit('offer.salary_viewed', created.id)).not.toHaveLength(0);
    });

    it('fills the job with the last position, and a back-out reopens it', async () => {
      const first = await sent(undefined, 'Priya Nair');
      const second = await sent(first.job, 'Arjun Menon');
      await post('hr', `/offers/${first.offerId}/response`, { decision: 'ACCEPTED' }).expect(200);
      await post('hr', `/offers/${second.offerId}/response`, { decision: 'ACCEPTED' }).expect(200);
      const full = (await get('hr', `/jobs/${first.job.id}`).expect(200)).body;
      expect(full).toMatchObject({ status: 'FILLED', filled: 2 });
      expect(full.history.slice(-2).map((h: { text: string }) => h.text)).toEqual([
        `Arjun Menon accepted ${second.code}: 2 of 2 positions filled`,
        'Status changed from Open to Filled',
      ]);

      expect(
        (await post('hr', `/offers/${second.offerId}/withdraw-acceptance`, { reason: ' ' }).expect(400)).body.code,
      ).toBe('offer.reason_required');
      const back = (
        await post('hr', `/offers/${second.offerId}/withdraw-acceptance`, { reason: 'Took another offer' }).expect(200)
      ).body;
      expect(back).toMatchObject({
        status: 'DECLINED',
        declineReason: 'Took another offer',
        application: { stage: 'OFFER', exit: 'WITHDRAWN' },
        viewer: { actions: [] },
      });
      expect((await get('hr', `/jobs/${first.job.id}`).expect(200)).body).toMatchObject({ status: 'OPEN', filled: 1 });
      const a = (await get('hr', `/applications/${second.appId}`).expect(200)).body;
      expect(a.history.at(-1)).toMatchObject({
        from: 'HIRED',
        to: 'WITHDRAWN',
        note: `Backed out after accepting ${second.code}: Took another offer`,
      });
    });

    it('declines, withdraws the link and refuses moves the life cycle does not allow', async () => {
      const declined = await sent();
      const d = (
        await post('hr', `/offers/${declined.offerId}/response`, { decision: 'DECLINED', reason: 'Counter-offer' })
      ).body;
      expect(d).toMatchObject({
        status: 'DECLINED',
        declineReason: 'Counter-offer',
        application: { stage: 'OFFER', exit: 'WITHDRAWN' },
      });
      expect((await get('hr', `/applications/${declined.appId}`).expect(200)).body.exitReason).toBe('Offer declined');

      const back = await sent();
      const draft = (await post('hr', `/offers/${back.offerId}/withdraw-link`).expect(200)).body;
      expect(draft).toMatchObject({ status: 'DRAFT', viewer: { actions: ['PREPARE_LETTER', 'SEND'] } });
      expect((await post('hr', `/offers/${back.offerId}/withdraw-link`).expect(409)).body.code).toBe('offer.not_sent');
      expect(
        (await post('hr', `/offers/${back.offerId}/response`, { decision: 'ACCEPTED' }).expect(409)).body.code,
      ).toBe('offer.not_sent');
      // A draft no longer blocks taking the candidate out.
      await post('hr', `/applications/${back.appId}/exit`, { exit: 'ON_HOLD', reason: 'Budget review' }).expect(200);
      expect((await post('hr', `/offers/${back.offerId}/send`).expect(409)).body.code).toBe('offer.wrong_stage');
    });

    it('validates the offer and refuses the wrong stage or a closed job', async () => {
      const { appId, job } = await ready();
      const code = async (patch: Record<string, unknown>) =>
        (await post('hr', `/applications/${appId}/offer`, offerBody(patch)).expect(400)).body.code;
      expect(await code({ joiningDate: '2020-01-01', expiryDate: '2020-01-01' })).toBe('offer.joining_in_past');
      expect(await code({ expiryDate: future(41) })).toBe('offer.expiry_after_joining');
      expect(await code({ lines: [{ label: 'Basic', amount: '0' }] })).toBe('offer.basic_required');
      expect(await code({ probationMonths: 5 })).toBe('request.invalid');
      expect(await code({ lines: [{ label: 'Basic', amount: '-5' }] })).toBe('request.invalid');
      expect(await code({ lines: [] })).toBe('request.invalid');
      expect(await code({ status: 'ACCEPTED' })).toBe('request.invalid');

      const early = await candidateAt('HR_INTERVIEW', job, 'Arjun Menon');
      expect((await post('hr', `/applications/${early.appId}/offer`, offerBody()).expect(409)).body.code).toBe(
        'offer.wrong_stage',
      );

      await post('hr', `/jobs/${job.id}/close`).expect(200);
      expect((await post('hr', `/applications/${appId}/offer`, offerBody()).expect(409)).body.code).toBe(
        'offer.job_closed',
      );
    });

    it('lists, searches and counts', async () => {
      const x = await sent(undefined, 'Meera Pillai');
      const list = (await get('hr', `/offers?q=Meera&status=SENT&pageSize=100`).expect(200)).body;
      expect(list.items.map((o: { id: string }) => o.id)).toContain(x.offerId);
      const one = (await get('hr', `/offers?applicationId=${x.appId}`).expect(200)).body;
      expect(one).toMatchObject({ total: 1, items: [{ id: x.offerId, code: x.code, total: { currency: 'AED' } }] });
      // The list carries the package total only — the lines stay on the detail — and the read is audited, no amounts.
      expect(one.items[0]).not.toHaveProperty('lines');
      const viewed = await w.prisma.auditLog.findMany({
        where: { action: 'offer.salary_list_viewed', after: { path: ['offerIds'], array_contains: [x.offerId] } },
      });
      expect(viewed).not.toHaveLength(0);
      expect(JSON.stringify(viewed.map((v) => v.after))).not.toMatch(/13000|9000/);
      const s = (await get('hr', '/offers/summary?locationId=Dubai').expect(200)).body;
      expect(s.sent).toBeGreaterThanOrEqual(1);
      expect(Object.keys(s).sort()).toEqual([
        'accepted',
        'acceptedNotOnboarded',
        'expired',
        'sent',
        'total',
        'waitingForOffer',
      ]);
    });
  });

  describe('access (BR-HIR-022)', () => {
    it('refuses roles without the Offers permission', async () => {
      const x = await sent();
      for (const who of ['teamLead', 'employee', 'officeAdmin'] as const) {
        await get(who, '/offers').expect(403);
        await get(who, `/offers/${x.offerId}`).expect(403);
        await get(who, `/applications/${x.appId}/documents`).expect(403);
        await post(who, `/offers/${x.offerId}/response`, { decision: 'ACCEPTED' }).expect(403);
      }
    });

    it('a Recruiter works on offers of their own jobs only; another job’s offer is 404', async () => {
      const own = await w.job(true, 'recruiter');
      const mine = await ready(own);
      const offer = (await post('recruiter', `/applications/${mine.appId}/offer`, offerBody()).expect(201)).body;
      expect(offer).toMatchObject({ total: { amount: '13000.00' }, viewer: { canSeeSalary: true } });

      const other = await sent();
      await get('recruiter', `/offers/${other.offerId}`).expect(404);
      await get('recruiter', `/applications/${other.appId}/documents`).expect(404);
      await post('recruiter', `/offers/${other.offerId}/withdraw-link`).expect(404);
      const list = (await get('recruiter', '/offers?pageSize=100').expect(200)).body;
      expect(list.items.map((o: { id: string }) => o.id)).toContain(offer.id);
      expect(list.items.map((o: { id: string }) => o.id)).not.toContain(other.offerId);
    });
  });
});
