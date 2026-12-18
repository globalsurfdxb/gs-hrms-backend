import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN } from '../app.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* The candidate's offer link (hiring step 6b, BR-HIR-014, 034; security.md §5). Public routes are called with no
   session at all. Each public route allows 10 writes / downloads a minute per IP, so this spec stays under that. */
describe('Offer link (candidate, public) API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  const get = (who: Who, path: string) => w.as[who].get(`/api/hiring${path}`);
  const post = (who: Who, path: string, body?: object) => w.send(who, 'post', path, body);
  const pub = () => request(app.getHttpServer());
  const open = (token: string) => pub().get('/api/public/offer').set('X-Offer-Token', token);
  const pdf = (token: string) => pub().get('/api/public/offer/letter.pdf').set('X-Offer-Token', token);
  const answer = (token: string, what: 'accept' | 'decline', body: object) =>
    pub().post(`/api/public/offer/${what}`).set('Origin', ORIGIN).set('X-Offer-Token', token).send(body);
  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items;
  const tokenOf = (linkUrl: string) => linkUrl.split('/offer/respond/')[1] as string;

  /** A SENT offer for "Priya Nair" with a plain letter (no template dependence) and its link token. */
  async function sentOffer() {
    const job = await w.job();
    const c = (await post('hr', '/candidates', w.candidate({ jobId: job.id })).expect(201)).body;
    const appId = c.applications[0].id as string;
    await post('hr', `/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
    await post('hr', `/applications/${appId}/documents/waive`, { reason: 'Internal move' }).expect(200);
    const offer = (
      await post('hr', `/applications/${appId}/offer`, {
        lines: [{ label: 'Basic', amount: '9000' }],
        joiningDate: future(40),
        probationMonths: 6,
        expiryDate: future(7),
      }).expect(201)
    ).body as { id: string; code: string };
    await post('hr', `/offers/${offer.id}/letter`).expect(200);
    await post('hr', `/offers/${offer.id}/letter`, { html: '<p>Dear Priya, welcome aboard.</p>' }).expect(200);
    const sent = (await post('hr', `/offers/${offer.id}/send`).expect(200)).body;
    return { ...offer, appId, token: tokenOf(sent.linkUrl), sent };
  }

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });
  afterAll(() => app.close());

  it('send shows the link once (only its hash is stored); the detail shows the link state', async () => {
    const o = await sentOffer();
    expect(o.sent.linkUrl).toMatch(new RegExp(`^${ORIGIN}/offer/respond/[A-Za-z0-9_-]{43}$`));
    expect(o.sent.link).toMatchObject({ active: true, viewedAt: null, downloadedAt: null });
    const detail = (await get('hr', `/offers/${o.id}`).expect(200)).body;
    expect(detail.linkUrl).toBeUndefined();
    const row = await w.prisma.offer.findUniqueOrThrow({ where: { id: o.id }, select: { linkTokenHash: true } });
    expect(row.linkTokenHash).not.toContain(o.token);
    expect(row.linkTokenHash).toHaveLength(43);
  });

  it('every invalid link is the same 404 — missing, malformed or unknown', async () => {
    const missing = await pub().get('/api/public/offer').expect(404);
    const malformed = await open('not-a-token').expect(404);
    const unknown = await open('A'.repeat(43)).expect(404);
    for (const r of [missing, malformed, unknown]) expect(r.body.code).toBe('offer_link.invalid');
    expect(malformed.body.message).toBe(unknown.body.message);
  });

  it('BR-HIR-014: open → download → accept with the name on file and a signature; then the outcome only', async () => {
    const o = await sentOffer();

    const page = (await open(o.token).expect(200)).body;
    expect(Object.keys(page).sort()).toEqual(
      [
        'code',
        'company',
        'downloaded',
        'expiryDate',
        'firstName',
        'job',
        'joiningDate',
        'letterHtml',
        'location',
        'probationMonths',
        'respondedAt',
        'signedCopyUntil',
        'signedName',
        'state',
      ].sort(),
    );
    expect(page).toMatchObject({
      state: 'OPEN',
      code: o.code,
      firstName: 'Priya',
      downloaded: false,
      letterHtml: '<p>Dear Priya, welcome aboard.</p>',
      location: { city: 'Dubai', country: 'UAE' },
    });
    await open(o.token).expect(200);
    const afterOpen = (await get('hr', `/offers/${o.id}`).expect(200)).body;
    expect(afterOpen.link.viewedAt).not.toBeNull();
    expect(afterOpen.events.filter((e: { text: string }) => e.text === 'Candidate opened the letter')).toHaveLength(1);
    expect(await audit('offer.link_viewed', o.id)).toHaveLength(2);

    // The answer unlocks only after the download.
    const early = await answer(o.token, 'accept', { name: 'Priya Nair', signature: PNG, agree: true }).expect(409);
    expect(early.body.code).toBe('offer_link.download_first');
    const file = await pdf(o.token).responseType('blob').expect(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['content-disposition']).toContain(`Offer_letter_${o.code}.pdf`);
    expect((file.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await open(o.token).expect(200)).body.downloaded).toBe(true);

    const wrongName = await answer(o.token, 'accept', { name: 'Priya Nayar', signature: PNG, agree: true }).expect(400);
    expect(wrongName.body).toMatchObject({
      code: 'offer_link.name_mismatch',
      message: 'Enter your name exactly as it appears on the offer: Priya Nair.',
    });
    const badSignature = await answer(o.token, 'accept', {
      name: 'Priya Nair',
      signature: 'data:image/png;base64,PHNjcmlwdD4=',
      agree: true,
    }).expect(400);
    expect(badSignature.body.code).toBe('offer_link.signature_invalid');
    await answer(o.token, 'accept', { name: 'Priya Nair', signature: PNG, agree: false }).expect(400);
    // How they signed is one of drawn / typed / uploaded.
    await answer(o.token, 'accept', {
      name: 'Priya Nair',
      signature: PNG,
      signatureMethod: 'STAMP',
      agree: true,
    }).expect(400);
    // Writes need the HRMS origin even without a session (CSRF).
    await pub()
      .post('/api/public/offer/accept')
      .set('X-Offer-Token', o.token)
      .send({ name: 'Priya Nair', signature: PNG, agree: true })
      .expect(403);

    const accepted = (
      await answer(o.token, 'accept', {
        name: 'priya  NAIR',
        signature: PNG,
        signatureMethod: 'TYPED',
        agree: true,
      }).expect(200)
    ).body;
    const joining = future(40);
    expect(accepted).toMatchObject({
      state: 'ACCEPTED',
      signedName: 'Priya Nair',
      signedCopyUntil: joining,
      letterHtml: null,
    });
    const hr = (await get('hr', `/offers/${o.id}`).expect(200)).body;
    expect(hr).toMatchObject({
      status: 'ACCEPTED',
      respondedVia: 'LINK',
      signed: { name: 'Priya Nair' },
      application: { stage: 'HIRED' },
    });
    expect(hr.events.at(-1)).toMatchObject({
      by: 'Candidate (offer link)',
      text: 'Accepted and e-signed by the candidate (Priya Nair, typed signature)',
    });
    const [acceptRow] = await audit('offer.accepted', o.id);
    expect(acceptRow).toMatchObject({
      actor: { id: null, label: 'Candidate (offer link)' },
      after: { via: 'LINK', signed: true, signatureMethod: 'TYPED' },
    });

    const twice = await answer(o.token, 'accept', { name: 'Priya Nair', signature: PNG, agree: true }).expect(409);
    expect(twice.body.code).toBe('offer_link.answered');
    expect((await open(o.token).expect(200)).body).toMatchObject({ state: 'ACCEPTED', letterHtml: null });

    // BR-HIR-034: the signed copy from the link until joining, and on HR's download.
    const signedCopy = await pdf(o.token).responseType('blob').expect(200);
    expect(signedCopy.headers['content-disposition']).toContain(`Signed_offer_letter_${o.code}.pdf`);
    const hrCopy = await get('hr', `/offers/${o.id}/letter.pdf`).responseType('blob').expect(200);
    expect(hrCopy.headers['content-disposition']).toContain(`Signed_offer_letter_${o.code}.pdf`);

    // After the joining date the link no longer gives the copy.
    await w.prisma.offer.update({
      where: { id: o.id },
      data: { joiningDate: new Date(`${future(-1)}T00:00:00Z`), expiryDate: new Date(`${future(-2)}T00:00:00Z`) },
    });
    expect((await open(o.token).expect(200)).body.signedCopyUntil).toBeNull();
    expect((await pdf(o.token).expect(409)).body.code).toBe('offer_link.no_copy');
  });

  it('BR-HIR-014: declining needs the download and a reason; the candidate leaves the pipeline', async () => {
    const o = await sentOffer();
    expect((await answer(o.token, 'decline', { reason: 'Other offer' }).expect(409)).body.code).toBe(
      'offer_link.download_first',
    );
    await pdf(o.token).expect(200);
    await answer(o.token, 'decline', { reason: '   ' }).expect(400);
    const declined = (await answer(o.token, 'decline', { reason: 'I accepted another offer' }).expect(200)).body;
    expect(declined).toMatchObject({ state: 'DECLINED', signedName: null, signedCopyUntil: null });
    const hr = (await get('hr', `/offers/${o.id}`).expect(200)).body;
    expect(hr).toMatchObject({
      status: 'DECLINED',
      respondedVia: 'LINK',
      declineReason: 'I accepted another offer',
      signed: null,
      application: { exit: 'WITHDRAWN' },
    });
    expect((await pdf(o.token).expect(409)).body.code).toBe('offer_link.no_copy');
  });

  it('BR-HIR-014: a page that does not say how the signature was made is recorded as drawn', async () => {
    const o = await sentOffer();
    await pdf(o.token).expect(200);
    await answer(o.token, 'accept', { name: 'Priya Nair', signature: PNG, agree: true }).expect(200);
    const hr = (await get('hr', `/offers/${o.id}`).expect(200)).body;
    expect(hr.events.at(-1).text).toBe('Accepted and e-signed by the candidate (Priya Nair, drawn signature)');
    expect((await audit('offer.accepted', o.id))[0].after).toMatchObject({ signatureMethod: 'DRAWN' });
  });

  it('BR-HIR-034: send again issues a new link (the old one dies); withdrawing kills the link', async () => {
    const o = await sentOffer();
    await open(o.token).expect(200);
    const again = (await post('hr', `/offers/${o.id}/send`).expect(200)).body;
    const second = tokenOf(again.linkUrl);
    expect(second).not.toBe(o.token);
    await open(o.token).expect(404);
    await open(second).expect(200);

    const withdrawn = (await post('hr', `/offers/${o.id}/withdraw-link`).expect(200)).body;
    expect(withdrawn.link).toEqual({ active: false, issuedAt: null, viewedAt: null, downloadedAt: null });
    await open(second).expect(404);
  });

  it('BR-HIR-014: an expired offer (location timezone) shows no letter and cannot be answered', async () => {
    const o = await sentOffer();
    await w.prisma.offer.update({ where: { id: o.id }, data: { expiryDate: new Date(`${future(-1)}T00:00:00Z`) } });
    expect((await open(o.token).expect(200)).body).toMatchObject({ state: 'EXPIRED', letterHtml: null });
    expect((await pdf(o.token).expect(409)).body.code).toBe('offer_link.expired');
    const late = await answer(o.token, 'accept', { name: 'Priya Nair', signature: PNG, agree: true }).expect(409);
    expect(late.body.code).toBe('offer_link.expired');
    // HR may still record an answer after expiry (BR-HIR-028).
    await post('hr', `/offers/${o.id}/response`, { decision: 'DECLINED' }).expect(200);
    expect((await open(o.token).expect(200)).body.state).toBe('DECLINED');
  });

  it('the database refuses a signature that did not come from the link', async () => {
    const o = await sentOffer();
    await expect(
      w.prisma.offer.update({
        where: { id: o.id },
        data: { signature: new Uint8Array([1]), signedName: 'X', signedAt: new Date() },
      }),
    ).rejects.toThrow(/offers_signature_check/);
  });
});
