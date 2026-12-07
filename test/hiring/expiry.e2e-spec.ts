import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HiringExpiryService } from '../../src/modules/hiring/application/hiring-expiry.service.js';
import { JobsRepository, NO_OFFER_OUT } from '../../src/modules/hiring/infrastructure/jobs.repository.js';
import { createTestApp } from '../app.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* The hourly expiry run (Q2 + Q15, decided 2026-12-07): SENT offers become EXPIRED after their expiry date
   (BR-HIR-050) and OPEN / ON_HOLD jobs close after their closing date (BR-HIR-051). The scheduler does not run in
   tests; the run is called directly. Dates are moved into the past in the database, so only records that really are
   over are touched on the shared e2e database. Jobs come from the fixture (Dubai). */
describe('Hiring expiry run', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let expiry: HiringExpiryService;
  const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const asDate = (d: string) => new Date(`${d}T00:00:00.000Z`);

  const get = (who: Who, path: string) => w.as[who].get(`/api/hiring${path}`);
  const post = (who: Who, path: string, body?: object) => w.send(who, 'post', path, body);
  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items;
  const tokenOf = (linkUrl: string) => linkUrl.split('/offer/respond/')[1] as string;

  /** A SENT offer on a new job, with its link token. */
  async function sentOffer() {
    const job = await w.job();
    const c = (await post('hr', '/candidates', w.candidate({ jobId: job.id })).expect(201)).body;
    const appId = c.applications[0].id as string;
    await post('hr', `/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
    await post('hr', `/applications/${appId}/documents/waive`, { reason: 'Internal move' }).expect(200);
    const offer = (
      await post('hr', `/applications/${appId}/offer`, {
        lines: [{ label: 'Basic', amount: '9000' }],
        joiningDate: day(40),
        probationMonths: 6,
        expiryDate: day(7),
      }).expect(201)
    ).body as { id: string };
    await post('hr', `/offers/${offer.id}/letter`).expect(200);
    await post('hr', `/offers/${offer.id}/letter`, { html: '<p>Dear Priya, welcome aboard.</p>' }).expect(200);
    const sent = (await post('hr', `/offers/${offer.id}/send`).expect(200)).body;
    return { job, appId, offerId: offer.id, token: tokenOf(sent.linkUrl) };
  }

  /** The expiry date (last day to answer) moved into the past. */
  const expire = (offerId: string, d = day(-2)) =>
    w.prisma.offer.update({ where: { id: offerId }, data: { expiryDate: asDate(d) } });
  const passClosingDate = (jobId: string, d = day(-2)) =>
    w.prisma.job.update({ where: { id: jobId }, data: { closingDate: asDate(d) } });

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
    expiry = app.get(HiringExpiryService);
  });
  afterAll(() => app.close());

  describe('BR-HIR-050 offers expire', () => {
    it('marks a SENT offer EXPIRED the day after its expiry date, with a timeline line and an audit row', async () => {
      const o = await sentOffer();
      await expiry.run();
      expect((await get('hr', `/offers/${o.offerId}`).expect(200)).body.status).toBe('SENT');

      const expiryDay = day(-2);
      await expire(o.offerId, expiryDay);
      expect((await expiry.run()).offersExpired).toBeGreaterThanOrEqual(1);
      const detail = (await get('hr', `/offers/${o.offerId}`).expect(200)).body;
      expect(detail).toMatchObject({ status: 'EXPIRED', expired: true });
      expect(detail.viewer.actions).toEqual(['WITHDRAW_LINK', 'RECORD_RESPONSE']);
      expect(detail.events.at(-1)).toMatchObject({ by: 'system', text: `Expired: no answer by ${expiryDay}` });
      const [row] = await audit('offer.expired', o.offerId);
      expect(row).toMatchObject({
        actor: { id: null, label: 'system' },
        before: { status: 'SENT' },
        after: { status: 'EXPIRED', expiryDate: expiryDay },
      });

      // Idempotent: a second run leaves it alone.
      await expiry.run();
      expect(await audit('offer.expired', o.offerId)).toHaveLength(1);
    });

    it('keeps an offer whose last day is today in the location', async () => {
      const o = await sentOffer();
      await expire(o.offerId, day(0));
      // Dubai is ahead of UTC, so "today" there is today or tomorrow in UTC — never yesterday.
      await expiry.run();
      expect((await get('hr', `/offers/${o.offerId}`).expect(200)).body.status).toBe('SENT');
    });

    it('the candidate link says expired; HR can still record the answer (Q6)', async () => {
      const o = await sentOffer();
      await expire(o.offerId);
      await expiry.run();

      const link = await request(app.getHttpServer())
        .get('/api/public/offer')
        .set('X-Offer-Token', o.token)
        .expect(200);
      expect(link.body.state).toBe('EXPIRED');

      const answered = await post('hr', `/offers/${o.offerId}/response`, {
        decision: 'ACCEPTED',
        note: 'Accepted by phone after the expiry date.',
      }).expect(200);
      expect(answered.body.status).toBe('ACCEPTED');
    });

    it('an expired offer is not sent again, even after HR withdraws the link (dates are fixed until the extension)', async () => {
      const o = await sentOffer();
      await expire(o.offerId);
      await expiry.run();

      expect((await post('hr', `/offers/${o.offerId}/send`).expect(409)).body.code).toBe('offer.invalid_transition');
      // Still out with the candidate: the application cannot be exited until the offer is withdrawn.
      expect(
        (await post('hr', `/applications/${o.appId}/exit`, { exit: 'REJECTED', reason: 'Skills mismatch' }).expect(409))
          .body.code,
      ).toBe('application.offer_out');

      const withdrawn = await post('hr', `/offers/${o.offerId}/withdraw-link`).expect(200);
      expect(withdrawn.body.status).toBe('DRAFT');
      await request(app.getHttpServer()).get('/api/public/offer').set('X-Offer-Token', o.token).expect(404);
      expect((await post('hr', `/offers/${o.offerId}/send`).expect(409)).body.code).toBe('offer.expiry_passed');
      expect((await get('hr', `/offers/${o.offerId}`).expect(200)).body.status).toBe('DRAFT');
    });

    it('counts expired offers on the Offers page', async () => {
      const o = await sentOffer();
      await expire(o.offerId);
      await expiry.run();
      expect((await get('hr', '/offers/summary').expect(200)).body.expired).toBeGreaterThanOrEqual(1);
    });
  });

  describe('BR-HIR-051 jobs close after their closing date', () => {
    it('closes an OPEN job the day after its closing date, with a History line and an audit row', async () => {
      const job = await w.job();
      await expiry.run();
      expect((await get('hr', `/jobs/${job.id}`).expect(200)).body.status).toBe('OPEN');

      const closingDay = day(-2);
      await passClosingDate(job.id, closingDay);
      expect((await expiry.run()).jobsClosed).toBeGreaterThanOrEqual(1);
      const closed = (await get('hr', `/jobs/${job.id}`).expect(200)).body;
      expect(closed.status).toBe('CLOSED');
      expect(closed.history.at(-1)).toMatchObject({
        text: `Closed automatically from Open: the closing date ${closingDay} has passed`,
      });
      const [row] = await audit('job.auto_closed', job.id);
      expect(row).toMatchObject({
        actor: { id: null, label: 'system' },
        before: { status: 'OPEN' },
        after: { status: 'CLOSED', closingDate: closingDay },
      });
    });

    it('closes a job ON_HOLD too, but never a DRAFT', async () => {
      const held = await w.job();
      await post('hr', `/jobs/${held.id}/hold`).expect(200);
      const draft = await w.job(false);
      await passClosingDate(held.id);
      await passClosingDate(draft.id);
      await expiry.run();
      expect((await get('hr', `/jobs/${held.id}`).expect(200)).body.status).toBe('CLOSED');
      expect((await get('hr', `/jobs/${draft.id}`).expect(200)).body.status).toBe('DRAFT');
    });

    it('leaves a job open while an offer is out with a candidate (D7), and closes it once the offer expired', async () => {
      const o = await sentOffer();
      await passClosingDate(o.job.id);
      await expiry.run();
      expect((await get('hr', `/jobs/${o.job.id}`).expect(200)).body.status).toBe('OPEN');

      await expire(o.offerId);
      await expiry.run();
      expect((await get('hr', `/offers/${o.offerId}`).expect(200)).body.status).toBe('EXPIRED');
      expect((await get('hr', `/jobs/${o.job.id}`).expect(200)).body.status).toBe('CLOSED');
    });

    it('the close re-checks "no offer out" in its write: an offer sent after the run read the job keeps it open', async () => {
      // As if the run read the job just before HR sent this offer: sending does not touch the job's updatedAt.
      const o = await sentOffer();
      await passClosingDate(o.job.id);
      const jobs = app.get(JobsRepository);
      const read = (await jobs.findVisible(o.job.id, { all: true, employeeId: '' }))!;
      await expect(
        jobs.change(
          read,
          { status: 'CLOSED' },
          'Closed automatically',
          { action: 'job.auto_closed', before: {}, after: {} },
          { id: null, label: 'system' },
          undefined,
          NO_OFFER_OUT,
        ),
      ).rejects.toMatchObject({ code: 'job.changed' });
      expect((await get('hr', `/jobs/${o.job.id}`).expect(200)).body.status).toBe('OPEN');
    });

    it('opens, resumes and reopens only with a closing date of today or later; reopen can move it', async () => {
      const draft = await w.job(false);
      await passClosingDate(draft.id);
      expect((await post('hr', `/jobs/${draft.id}/open`).expect(409)).body.code).toBe('job.closing_date_passed');

      const job = await w.job();
      await passClosingDate(job.id);
      await expiry.run();
      expect((await post('hr', `/jobs/${job.id}/reopen`).expect(409)).body.code).toBe('job.closing_date_passed');
      await post('hr', `/jobs/${job.id}/reopen`, { closingDate: day(-1) }).expect(409);
      await post('hr', `/jobs/${job.id}/reopen`, { closingDate: '2027-02-30' }).expect(400);

      const newDay = day(30);
      const reopened = (await post('hr', `/jobs/${job.id}/reopen`, { closingDate: newDay }).expect(200)).body;
      expect(reopened).toMatchObject({ status: 'OPEN', closingDate: newDay });
      expect(reopened.history.at(-1).text).toBe(`Status changed from Closed to Open, closing date moved to ${newDay}`);
      const [row] = await audit('job.reopened', job.id);
      expect(row.after).toEqual({ status: 'OPEN', closingDate: newDay });

      // Still open after the next run.
      await expiry.run();
      expect((await get('hr', `/jobs/${job.id}`).expect(200)).body.status).toBe('OPEN');
    });

    it('reopen with a new date still needs full hiring access', async () => {
      const job = await w.job();
      await passClosingDate(job.id);
      await expiry.run();
      await post('teamLead', `/jobs/${job.id}/reopen`, { closingDate: day(30) }).expect(403);
      await post('employee', `/jobs/${job.id}/reopen`, { closingDate: day(30) }).expect(403);
    });
  });
});
