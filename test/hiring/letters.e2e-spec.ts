import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN } from '../app.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* Offer-letter templates, letter settings and the letter PDF (hiring step 6a, BR-HIR-029…033). e2e runs share one
   database, so template and settings changes happen on a location and a company made for this run — Dubai's own
   letter and GS IT's stay on the built-in template the offers spec expects. The Dubai settings are written with their
   defaults (letters per company, Muneer, Global Surf IT LLC). */
describe('Offer-letter templates and PDF API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let locationId: string;
  let company: { id: string; name: string };
  const tag = () => randomBytes(3).toString('hex');
  const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  const get = (who: Who, path: string) => w.as[who].get(`/api/hiring${path}`);
  const put = (who: Who, path: string, body?: object) => w.send(who, 'put', path, body);
  const post = (who: Who, path: string, body?: object) => w.send(who, 'post', path, body);
  const del = (who: Who, path: string) => w.as[who].delete(`/api/hiring${path}`).set('Origin', ORIGIN);
  const upload = (who: Who, fields: Record<string, string>, bytes: Buffer, name: string) => {
    const r = w.as[who].post('/api/hiring/letter-templates/upload').set('Origin', ORIGIN);
    for (const [k, v] of Object.entries(fields)) r.field(k, v);
    return r.attach('file', bytes, name);
  };
  const audit = async (action: string, entityId: string) =>
    (await w.as.superAdmin.get(`/api/admin/audit?action=${action}&entityId=${entityId}`).expect(200)).body.items;

  /** A DRAFT offer for a candidate at Offer with the document check waived. */
  async function draftOffer() {
    const job = await w.job();
    const c = (await post('hr', '/candidates', w.candidate({ jobId: job.id })).expect(201)).body;
    const appId = c.applications[0].id as string;
    await post('hr', `/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
    await post('hr', `/applications/${appId}/documents/waive`, { reason: 'Internal move' }).expect(200);
    const offer = (
      await post('hr', `/applications/${appId}/offer`, {
        lines: [
          { label: 'Basic', amount: '9000' },
          { label: 'Housing', amount: '2500' },
        ],
        joiningDate: future(40),
        probationMonths: 6,
        expiryDate: future(7),
      }).expect(201)
    ).body;
    return offer as { id: string; code: string; company: { id: string } };
  }

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
    const city = `Letters ${tag()}`;
    const loc = await w.as.superAdmin
      .post('/api/org/locations')
      .set('Origin', ORIGIN)
      .send({
        name: `Test Country ${city}`,
        city,
        currency: 'aed',
        timezone: 'Asia/Dubai',
        phoneCode: '+971',
        phoneDigits: 9,
        template: 'UAE',
      })
      .expect(201);
    locationId = loc.body.id;
    const shortCode = `L${tag()}`.toUpperCase();
    const co = await w.as.superAdmin
      .post('/api/org/companies')
      .set('Origin', ORIGIN)
      .send({ name: `Letters Co ${shortCode}`, shortCode, location: 'Dubai' })
      .expect(201);
    company = { id: co.body.id, name: co.body.name };
    // Dubai keeps letters per company (the default) — written explicitly so this spec does not depend on earlier runs.
    const dubai = (await get('hr', '/letter-templates').expect(200)).body.locations.find(
      (l: { id: string }) => l.id === 'Dubai',
    );
    await put('hr', '/letter-settings/Dubai', {
      perCompany: true,
      signatoryName: 'Muneer',
      signatoryTitle: 'General Manager',
      legalEntity: 'Global Surf IT LLC',
      footer: '',
      updatedAt: dubai.settings.updatedAt ?? undefined,
    }).expect(200);
  });
  afterAll(() => app.close());

  describe('access', () => {
    it.each([
      ['recruiter', 'auth.forbidden'],
      ['teamLead', 'auth.forbidden'],
      ['officeAdmin', 'auth.forbidden'],
      ['employee', 'auth.forbidden'],
    ] as const)('refuses %s (403)', async (who, code) => {
      expect((await get(who, '/letter-templates').expect(403)).body.code).toBe(code);
    });

    it('lets the Talent Acquisition Manager view but not change (Q3: Operations → Settings → View)', async () => {
      await get('taManager', `/letter-templates/current?locationId=${locationId}`).expect(200);
      const r = await put('taManager', '/letter-templates', { locationId, html: '<p>x</p>' }).expect(403);
      expect(r.body.code).toBe('auth.forbidden');
    });

    it('needs Operations → Settings → Edit to change a template (Recruiter: no settings permission)', async () => {
      const r = await put('recruiter', '/letter-templates', { locationId, html: '<p>x</p>' }).expect(403);
      expect(r.body.code).toBe('auth.forbidden');
    });
  });

  it('lists every location with its settings, slots and the merge fields', async () => {
    const body = (await get('hr', '/letter-templates').expect(200)).body;
    expect(body.fields).toHaveLength(24);
    const dubai = body.locations.find((l: { id: string }) => l.id === 'Dubai');
    expect(dubai).toMatchObject({ country: 'UAE', settings: { perCompany: true, signatoryName: 'Muneer' } });
    expect(dubai.slots[0]).toMatchObject({ company: null });
    expect(dubai.slots.map((s: { company: { id: string } | null }) => s.company?.id)).toContain(company.id);
    const mine = body.locations.find((l: { id: string }) => l.id === locationId);
    expect(mine.settings).toMatchObject({ saved: false, perCompany: false, legalEntity: 'Global Surf IT LLC' });
    expect(mine.slots[0]).toMatchObject({ custom: false, latest: null, usedSource: 'BUILT_IN' });
  });

  it('BR-HIR-029/030: saves sanitised versions, uploads files, resets to the built-in letter, keeps history', async () => {
    const slot = `/letter-templates/current?locationId=${locationId}`;
    expect((await get('hr', slot).expect(200)).body).toMatchObject({ source: 'BUILT_IN', history: [] });

    const saved = (
      await put('hr', '/letter-templates', {
        locationId,
        html:
          '<p onclick="steal()" class="c evil">Dear {{candidate.firstName}}, {{salary.words}}</p>' +
          '<script>alert(1)</script><img src="https://tracker.example/p.png"><iframe src="https://x"></iframe>',
      }).expect(200)
    ).body;
    expect(saved).toMatchObject({
      source: 'LOCATION',
      html: '<p class="c">Dear {{candidate.firstName}}, {{salary.words}}</p>',
      unknownFields: ['salary.words'],
    });
    expect(saved.history).toEqual([expect.objectContaining({ version: 1, source: 'EDITED', fileName: null })]);
    expect(await audit('letter_template.saved', saved.history[0].id)).toHaveLength(1);

    expect(
      (await put('hr', '/letter-templates', { locationId, html: '<script>x</script><p> </p>' }).expect(400)).body.code,
    ).toBe('letter_template.empty');

    const text = Buffer.from('Dear {{candidate.firstName}},\n\nWelcome <b>aboard</b>.\nRegards');
    const up = (await upload('hr', { locationId }, text, 'Offer letter.txt').expect(200)).body;
    expect(up.html).toBe(
      '<p>Dear {{candidate.firstName}},</p>\n<p>Welcome &lt;b&gt;aboard&lt;/b&gt;.<br />Regards</p>',
    );
    expect(up.history[0]).toMatchObject({ version: 2, source: 'UPLOAD', fileName: 'Offer letter.txt' });

    const html = Buffer.from('<html><head><style>p{}</style></head><body><p style="color:red">Hi</p></body></html>');
    const fromHtml = (await upload('hr', { locationId }, html, 'letter.html').expect(200)).body;
    expect(fromHtml.html).toBe('<p>Hi</p>');
    expect(fromHtml.notes[0]).toMatch(/HTML imported/);

    expect((await upload('hr', { locationId }, Buffer.from('not a zip'), 'x.docx').expect(400)).body.code).toBe(
      'letter_template.file_type',
    );
    expect((await upload('hr', { locationId }, Buffer.from('%PDF-1.7'), 'x.pdf').expect(400)).body.code).toBe(
      'letter_template.pdf_not_supported',
    );
    expect((await upload('hr', { locationId }, Buffer.from([0, 1, 2]), 'x.txt').expect(400)).body.code).toBe(
      'letter_template.file_type',
    );

    const reset = (await del('hr', `/letter-templates?locationId=${locationId}`).expect(200)).body;
    expect(reset).toMatchObject({ source: 'BUILT_IN' });
    expect(reset.history.map((v: { version: number; source: string }) => [v.version, v.source])).toEqual([
      [4, 'RESET'],
      [3, 'UPLOAD'],
      [2, 'UPLOAD'],
      [1, 'EDITED'],
    ]);
    expect((await del('hr', `/letter-templates?locationId=${locationId}`).expect(409)).body.code).toBe(
      'letter_template.not_custom',
    );
  });

  it('refuses a company that does not work in the location, and an unknown location', async () => {
    expect(
      (await get('hr', `/letter-templates/current?locationId=Kochi&companyId=${company.id}`).expect(400)).body.code,
    ).toBe('letter_template.invalid_company');
    await get('hr', '/letter-templates/current?locationId=Atlantis').expect(404);
  });

  it('previews a template with sample values (unsaved HTML too)', async () => {
    const built = (await post('hr', '/letter-templates/preview', { locationId }).expect(200)).body;
    expect(built.missing).toEqual([]);
    expect(built.html).toContain('Dear Hamza,');
    expect(built.html).toContain('data:image/svg+xml;base64,');
    const draft = (
      await post('hr', '/letter-templates/preview', {
        locationId,
        html: '<p>{{offer.reference}} {{bogus}}</p>',
      }).expect(200)
    ).body;
    expect(draft.html).toContain('OFF-0003');
    expect(draft.missing).toEqual(['bogus']);
  });

  it('saves letter settings with a concurrency guard, and audits them', async () => {
    const body = {
      perCompany: false,
      signatoryName: ' Aisha Khan ',
      signatoryTitle: 'HR Director',
      legalEntity: 'Global Surf IT LLC',
      footer: ' Line one \n\n Line two ',
    };
    const saved = (await put('hr', `/letter-settings/${locationId}`, body).expect(200)).body;
    expect(saved).toMatchObject({ saved: true, signatoryName: 'Aisha Khan', footer: 'Line one\nLine two' });
    expect(saved.updatedBy).toMatchObject({ employeeCode: 'GS-119' });
    expect(await audit('letter_settings.saved', locationId)).toHaveLength(1);

    const stale = { ...body, updatedAt: '2020-01-01T00:00:00.000Z' };
    expect((await put('hr', `/letter-settings/${locationId}`, stale).expect(409)).body.code).toBe(
      'letter_settings.changed',
    );
    await put('hr', '/letter-settings/Atlantis', body).expect(404);
    await put('hr', `/letter-settings/${locationId}`, { ...body, signatoryName: '' }).expect(400);

    const preview = (await post('hr', '/letter-templates/preview', { locationId }).expect(200)).body.html;
    expect(preview).toContain('Aisha Khan');
    expect(preview).toContain('Line one<br>Line two');
  });

  describe('an offer letter from a company template (BR-HIR-029/031/032)', () => {
    it('prepares from the company’s template, keeps a snapshot, takes HR’s wording and still checks fields', async () => {
      const tpl = (
        await put('hr', '/letter-templates', {
          locationId: 'Dubai',
          companyId: company.id,
          html: '<p>Hello {{candidate.firstName}} from {{company.name}}</p><p>{{signatory.name}}, {{signatory.title}}</p>',
        }).expect(200)
      ).body;
      const versionId = tpl.history[0].id as string;
      const offer = await draftOffer();

      const prepared = (await post('hr', `/offers/${offer.id}/letter`, { companyId: company.id }).expect(200)).body;
      expect(prepared).toMatchObject({
        letterTemplate: `TEMPLATE:${versionId}`,
        letterEdited: false,
        letterSignatory: { name: 'Muneer', title: 'General Manager' },
        company: { id: company.id },
      });
      expect(prepared.letterHtml).toBe(`<p>Hello Priya from ${company.name}</p><p>Muneer, General Manager</p>`);

      // BR-HIR-031: a later template version does not change a prepared letter.
      await put('hr', '/letter-templates', { locationId: 'Dubai', companyId: company.id, html: '<p>V2</p>' }).expect(
        200,
      );
      expect((await get('hr', `/offers/${offer.id}`).expect(200)).body.letterHtml).toBe(prepared.letterHtml);

      // BR-HIR-032: HR's own wording, sanitised; an unfilled field still blocks sending.
      expect(
        (await post('hr', `/offers/${offer.id}/letter`, { html: '<p>x</p>', companyId: company.id }).expect(400)).body
          .code,
      ).toBe('offer.letter_edit_with_company');
      const edited = (
        await post('hr', `/offers/${offer.id}/letter`, {
          html: '<p onclick="x()">Dear Priya, see {{start.time}}</p><script>alert(1)</script>',
        }).expect(200)
      ).body;
      expect(edited).toMatchObject({ letterEdited: true, letterHtml: '<p>Dear Priya, see {{start.time}}</p>' });
      const blocked = (await post('hr', `/offers/${offer.id}/send`).expect(400)).body;
      expect(blocked).toMatchObject({ code: 'offer.letter_incomplete', details: { fields: ['start.time'] } });
      expect(await audit('offer.letter_edited', offer.id)).toHaveLength(1);

      // Preparing again starts from the template in use (now V2) and clears the "edited" flag.
      const again = (await post('hr', `/offers/${offer.id}/letter`, { companyId: company.id }).expect(200)).body;
      expect(again).toMatchObject({ letterEdited: false, letterHtml: '<p>V2</p>' });
    });

    it('uses the built-in letter for a company without its own template', async () => {
      const offer = await draftOffer();
      // e2e runs share one database and template versions are never deleted: put the offer's company slot and the
      // Dubai slot back to the built-in letter first (409 letter_template.not_custom = already there).
      for (const q of [`locationId=Dubai&companyId=${offer.company.id}`, 'locationId=Dubai']) {
        expect([200, 409]).toContain((await del('hr', `/letter-templates?${q}`)).status);
      }
      const prepared = (await post('hr', `/offers/${offer.id}/letter`).expect(200)).body;
      expect(prepared).toMatchObject({ letterTemplate: 'BUILT_IN:UAE', letterSignatory: { name: 'Muneer' } });
    });
  });

  describe('letter PDF', () => {
    it('downloads the prepared letter as a PDF for salary readers, audited; 409 before a letter', async () => {
      const offer = await draftOffer();
      expect((await get('hr', `/offers/${offer.id}/letter.pdf`).expect(409)).body.code).toBe('offer.letter_required');
      await post('hr', `/offers/${offer.id}/letter`).expect(200);

      const res = await get('hr', `/offers/${offer.id}/letter.pdf`).responseType('blob').expect(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers['content-disposition']).toContain(`Offer_letter_${offer.code}.pdf`);
      expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      expect(await audit('offer.letter_downloaded', offer.id)).toHaveLength(1);

      await get('employee', `/offers/${offer.id}/letter.pdf`).expect(403);
      await get('teamLead', `/offers/${offer.id}/letter.pdf`).expect(403);
    });

    it('is a 404 for a Recruiter on someone else’s job', async () => {
      const offer = await draftOffer();
      await post('hr', `/offers/${offer.id}/letter`).expect(200);
      await get('recruiter', `/offers/${offer.id}/letter.pdf`).expect(404);
    });

    it('previews a template as a PDF', async () => {
      const res = await post('hr', '/letter-templates/preview', { locationId, format: 'pdf' })
        .responseType('blob')
        .expect(200);
      expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    });
  });
});
