import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createTestApp, ORIGIN, signInAs } from '../app.js';
import { hiringWorld, type Who } from '../hiring/hiring-fixtures.js';

/* Onboarding cases O1a (spec onboarding-offboarding.md Part A, D1–D14): start from an accepted offer (prefilled,
   BR-ONB-016) or by hand, save steps (secrets sealed and masked, BR-ONB-017), preview salary, discard, list. e2e runs
   share one database, so tests find their own cases. */
describe('Onboarding API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;

  const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const get = (who: Who, path = '') => w.as[who].get(`/api/onboarding${path}`);
  const write = (who: Who, method: 'post' | 'patch' | 'delete', path = '', body?: object) =>
    w.as[who][method](`/api/onboarding${path}`).set('Origin', ORIGIN).send(body);

  /** An offer accepted by a new candidate (Dubai, AED). */
  async function acceptedOffer() {
    const job = await w.job(true);
    const created = await w.send('hr', 'post', '/candidates', w.candidate({ jobId: job.id })).expect(201);
    const appId = created.body.applications[0].id as string;
    await w.send('hr', 'post', `/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
    await w.send('hr', 'post', `/applications/${appId}/documents/waive`, { reason: 'Internal move' }).expect(200);
    const offer = (
      await w
        .send('hr', 'post', `/applications/${appId}/offer`, {
          lines: [
            { label: 'Basic', amount: '9000' },
            { label: 'Housing', amount: '3000' },
            { label: 'Phone', amount: '200' },
          ],
          joiningDate: future(20),
          probationMonths: 6,
          expiryDate: future(10),
        })
        .expect(201)
    ).body;
    await w.send('hr', 'post', `/offers/${offer.id}/letter`).expect(200);
    await w.send('hr', 'post', `/offers/${offer.id}/send`).expect(200);
    await w.send('hr', 'post', `/offers/${offer.id}/response`, { decision: 'ACCEPTED' }).expect(200);
    return { offerId: offer.id as string, code: offer.code as string };
  }

  const byHand = async (who: Who = 'hr', name = 'Zayd Rahman') =>
    (await write(who, 'post', '', { locationId: 'Dubai', name }).expect(201)).body;

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('start (BR-ONB-001, BR-ONB-016, D11)', () => {
    it('starts from an accepted offer, prefilled; a second start is 409 with the open case', async () => {
      const offer = await acceptedOffer();
      expect(
        (await get('hr', '/ready-offers').expect(200)).body.items.some(
          (o: { offerId: string }) => o.offerId === offer.offerId,
        ),
      ).toBe(true);

      const c = (await write('hr', 'post', '', { offerId: offer.offerId }).expect(201)).body;
      expect(c).toMatchObject({
        code: expect.stringMatching(/^ONB-\d{4,}$/),
        status: 'DRAFT',
        step: 1,
        progress: 10,
        name: 'Priya Nair',
        locationId: 'Dubai',
        joiningDate: future(20),
        offer: { id: offer.offerId, code: offer.code },
        employeeId: null,
        location: { template: 'UAE', currency: 'AED' },
        personal: { fullName: 'Priya Nair' },
        employment: { employmentType: 'Permanent', joiningDate: future(20) },
        viewer: { edit: true, discard: true, editIdentityBank: true, editSalary: true },
      });
      expect(c.personal.personalEmail).toMatch(/^priya\..+@example\.com$/);
      expect(c.salary.earnings).toEqual([
        { label: 'Basic Salary', amount: '9000.00' },
        { label: 'Accommodation Allowance', amount: '3000.00' },
      ]);
      expect(c.salary.unmapped).toEqual([{ label: 'Phone', amount: '200.00' }]);
      expect(c.history).toEqual([expect.objectContaining({ action: 'started', note: 'From the offer' })]);

      const again = (await write('hr', 'post', '', { offerId: offer.offerId }).expect(409)).body;
      expect(again).toMatchObject({ code: 'onboarding.exists', details: { onboardingId: c.id } });
      expect(
        (await get('hr', '/ready-offers').expect(200)).body.items.some(
          (o: { offerId: string }) => o.offerId === offer.offerId,
        ),
      ).toBe(false);

      const audit = await w.prisma.auditLog.findFirst({ where: { entityId: c.id, action: 'onboarding.started' } });
      expect(audit).toMatchObject({ module: 'Onboarding' });
    });

    it('refuses an unknown or not-accepted offer, and a by-hand start without a location or name', async () => {
      expect((await write('hr', 'post', '', { offerId: randomUUID() }).expect(404)).body.code).toBe('offer.not_found');
      expect((await write('hr', 'post', '', { locationId: 'Dubai' }).expect(400)).body.code).toBe(
        'onboarding.start_invalid',
      );
      expect((await write('hr', 'post', '', { locationId: 'Nowhere', name: 'A B' }).expect(400)).body.code).toBe(
        'onboarding.invalid_location',
      );
      const c = await byHand();
      expect(c).toMatchObject({ offer: null, personal: { fullName: 'Zayd Rahman' }, salary: { earnings: [] } });
    });

    it('roles without Onboarding get 403; Office Admin without Offers cannot start from an offer', async () => {
      for (const who of ['employee', 'teamLead', 'recruiter'] as Who[]) {
        await get(who).expect(403);
        await get(who, '/summary').expect(403);
        await write(who, 'post', '', { locationId: 'Dubai', name: 'A B' }).expect(403);
      }
      // Office Admin has Onboarding but not Offers by default (Recruiting is rank 4).
      expect((await get('officeAdmin', '/ready-offers').expect(403)).body.code).toBe('onboarding.offers_required');
      expect((await write('officeAdmin', 'post', '', { offerId: randomUUID() }).expect(403)).body.code).toBe(
        'onboarding.offers_required',
      );
      await byHand('officeAdmin', 'Office Started');
    });
  });

  it('a role limited to its own jobs (no full hiring access) cannot see or start accepted offers', async () => {
    // A throwaway employee and custom role (never the seeded personas): Onboarding View/Add and Offers View, but no
    // Jobs / Requisitions, so hiring would narrow it to its own jobs (BR-HIR-022).
    const tag = randomBytes(3).toString('hex');
    const iam = (method: 'post' | 'put' | 'delete', path: string, body?: object) =>
      w.as.superAdmin[method](`/api/iam${path}`).set('Origin', ORIGIN).send(body);
    const roles = (await w.as.superAdmin.get('/api/iam/roles').expect(200)).body as { id: string; name: string }[];
    const employeeRole = roles.find((r) => r.name === 'Employee')!;
    const role = (
      await iam('post', '/roles', {
        name: `Onboarding Clerk ${tag}`,
        permissions: ['employee:ops:onboarding', 'employee:ops:onboarding#add', 'hiring:recruiting:offers'],
      }).expect(201)
    ).body;
    const company = await w.prisma.company.findUniqueOrThrow({ where: { shortCode: 'GSIT' } });
    const code = `GS-9${randomInt(100_000, 1_000_000)}`;
    const e = await w.prisma.employee.create({
      data: {
        employeeCode: code,
        email: `onb-${tag}@hrms.local`,
        fullName: `Onboarding Tester ${tag}`,
        locationId: 'Dubai',
        companyId: company.id,
        roleId: employeeRole.id,
        employmentStatus: 'ACTIVE',
        employmentType: 'PERMANENT',
        dateOfJoining: new Date('2024-01-01'),
      },
    });
    try {
      await iam('put', `/employees/${e.id}/role`, { roleId: role.id }).expect(200);
      const clerk = await signInAs(app, code);
      expect((await clerk.get('/api/onboarding/ready-offers').expect(403)).body.code).toBe(
        'onboarding.offers_required',
      );
      const start = await clerk.post('/api/onboarding').set('Origin', ORIGIN).send({ offerId: randomUUID() });
      expect(start.status).toBe(403);
      expect(start.body.code).toBe('onboarding.offers_required');
      await clerk.get('/api/onboarding/summary').expect(200);
    } finally {
      await iam('put', `/employees/${e.id}/role`, { roleId: employeeRole.id });
      await iam('delete', `/roles/${role.id}`);
      await w.prisma.employee.delete({ where: { id: e.id } }).catch(() => undefined);
    }
  });

  describe('save (BR-ONB-017)', () => {
    it('seals secrets, returns them masked, keeps one left out and clears one sent as ""', async () => {
      const c = await byHand();
      const s1 = (
        await write('hr', 'patch', `/${c.id}`, {
          updatedAt: c.updatedAt,
          step: 3,
          personal: { fullName: '  Zayd   Rahman ', nationality: 'India' },
          identity: { passportNumber: 'p1234567', emiratesId: '784-1990-1234567-1', passportName: 'Zayd Rahman' },
          bank: { bankName: 'Emirates NBD', accountNumber: 'AE070331234567890123456' },
        }).expect(200)
      ).body;
      expect(s1).toMatchObject({ step: 3, progress: 30, name: 'Zayd Rahman' });
      expect(s1.identity.passportNumber).toMatch(/^•+4567$/);
      expect(s1.identity.passportName).toBe('Zayd Rahman');
      expect(s1.bank.accountNumber).toMatch(/^•+3456$/);

      const row = await w.prisma.onboarding.findUniqueOrThrow({ where: { id: c.id } });
      expect(JSON.stringify(row.draft)).not.toContain('P1234567');
      expect(JSON.stringify(row.draft)).not.toContain('AE070331234567890123456');

      const s2 = (
        await write('hr', 'patch', `/${c.id}`, {
          updatedAt: s1.updatedAt,
          step: 2,
          identity: { passportName: 'Zayd R', emiratesId: '' },
        }).expect(200)
      ).body;
      expect(s2.step).toBe(3);
      expect(s2.identity.passportNumber).toMatch(/4567$/);
      expect(s2.identity.emiratesId).toBeUndefined();
      expect(s2.history.map((e: { action: string }) => e.action)).toEqual(['started', 'saved', 'saved']);

      // The audit row lists which steps changed, never an answer.
      const audits = await w.prisma.auditLog.findMany({
        where: { entityId: c.id, action: 'onboarding.saved' },
        select: { before: true, after: true },
      });
      expect(JSON.stringify(audits)).not.toMatch(/4567|Zayd/);

      // Stale updatedAt.
      expect((await write('hr', 'patch', `/${c.id}`, { updatedAt: s1.updatedAt, step: 4 }).expect(409)).body.code).toBe(
        'onboarding.changed',
      );
    });

    it('Office Admin (no Identity & bank, no Salary) sees those sections as null and cannot change them', async () => {
      const c = await byHand();
      await write('hr', 'patch', `/${c.id}`, {
        updatedAt: c.updatedAt,
        identity: { passportNumber: 'P7654321' },
        salary: { earnings: [{ label: 'Basic Salary', amount: '9000' }], deductions: [], pfFullWage: false },
      }).expect(200);

      const seen = (await get('officeAdmin', `/${c.id}`).expect(200)).body;
      expect(seen).toMatchObject({ identity: null, bank: null, salary: null, documents: { details: null } });
      expect(seen.viewer).toMatchObject({ edit: true, editIdentityBank: false, editSalary: false, discard: false });
      expect(JSON.stringify(seen)).not.toContain('4321');

      const body = (patch: object) => ({ updatedAt: seen.updatedAt, ...patch });
      expect(
        (await write('officeAdmin', 'patch', `/${c.id}`, body({ identity: { passportName: 'x' } })).expect(403)).body
          .code,
      ).toBe('onboarding.identity_bank_required');
      expect(
        (
          await write(
            'officeAdmin',
            'patch',
            `/${c.id}`,
            body({ salary: { earnings: [], deductions: [], pfFullWage: false } }),
          ).expect(403)
        ).body.code,
      ).toBe('onboarding.salary_required');
      expect(
        (
          await write('officeAdmin', 'post', `/${c.id}/salary-preview`, {
            earnings: [],
            deductions: [],
            pfFullWage: false,
          }).expect(403)
        ).body.code,
      ).toBe('onboarding.salary_required');
      await write(
        'officeAdmin',
        'patch',
        `/${c.id}`,
        body({ personal: { fullName: 'Zayd Rahman', gender: 'Male' } }),
      ).expect(200);

      // Moving the case would clear the identity and salary it cannot change: refused, nothing lost.
      const now = (await get('officeAdmin', `/${c.id}`).expect(200)).body;
      expect(
        (await write('officeAdmin', 'patch', `/${c.id}`, { updatedAt: now.updatedAt, locationId: 'Kochi' }).expect(403))
          .body.code,
      ).toBe('onboarding.salary_required');
      const kept = (await get('hr', `/${c.id}`).expect(200)).body;
      expect(kept).toMatchObject({ locationId: 'Dubai', identity: { passportNumber: expect.stringMatching(/4321$/) } });
      expect(kept.salary.earnings).toHaveLength(1);

      // A case with nothing sensitive in it may be moved.
      const plain = await byHand('officeAdmin', 'Plain Move');
      await write('officeAdmin', 'patch', `/${plain.id}`, { updatedAt: plain.updatedAt, locationId: 'Kochi' }).expect(
        200,
      );

      // Identity a move would clear (the Emirates ID) needs Identity & bank → Edit.
      const eid = await byHand();
      const withEid = (
        await write('hr', 'patch', `/${eid.id}`, {
          updatedAt: eid.updatedAt,
          identity: { emiratesId: '784-1990-1234567-1' },
        }).expect(200)
      ).body;
      expect(
        (
          await write('officeAdmin', 'patch', `/${eid.id}`, {
            updatedAt: withEid.updatedAt,
            locationId: 'Kochi',
          }).expect(403)
        ).body.code,
      ).toBe('onboarding.identity_bank_required');
    });

    it('a by-hand case may move location (what depends on it is cleared); an offer case may not', async () => {
      const c = await byHand();
      const s = (
        await write('hr', 'patch', `/${c.id}`, {
          updatedAt: c.updatedAt,
          personal: { fullName: 'Zayd Rahman', personalMobile: '501234567', gender: 'Male' },
        }).expect(200)
      ).body;
      const moved = (
        await write('hr', 'patch', `/${c.id}`, { updatedAt: s.updatedAt, locationId: 'Kochi' }).expect(200)
      ).body;
      expect(moved).toMatchObject({ locationId: 'Kochi', location: { template: 'INDIA', currency: 'INR' } });
      expect(moved.personal).toEqual({ fullName: 'Zayd Rahman', gender: 'Male' });

      const offer = await acceptedOffer();
      const fromOffer = (await write('hr', 'post', '', { offerId: offer.offerId }).expect(201)).body;
      expect(
        (
          await write('hr', 'patch', `/${fromOffer.id}`, {
            updatedAt: fromOffer.updatedAt,
            locationId: 'Kochi',
          }).expect(409)
        ).body.code,
      ).toBe('onboarding.location_from_offer');
    });

    it('refuses an unknown role, bad document entries, unknown ids and bad bodies', async () => {
      const c = await byHand();
      expect(
        (
          await write('hr', 'patch', `/${c.id}`, {
            updatedAt: c.updatedAt,
            employment: { roleId: randomUUID() },
          }).expect(400)
        ).body.code,
      ).toBe('onboarding.invalid_role');
      const docs = { details: {}, notifyEmployee: true, reminderDays: [30], reminderTo: ['HR'] };
      expect(
        (
          await write('hr', 'patch', `/${c.id}`, {
            updatedAt: c.updatedAt,
            documents: { ...docs, expiries: { Passport: 'soon' } },
          }).expect(400)
        ).body.code,
      ).toBe('onboarding.invalid_documents');
      // A document named "__proto__" (raw JSON, so it is a real key) never reaches the prototype: the request
      // transformer drops it, and the service would refuse it (RESERVED_KEYS) and never writes keys onto objects.
      const polluting = await w.as.hr
        .patch(`/api/onboarding/${c.id}`)
        .set('Origin', ORIGIN)
        .set('Content-Type', 'application/json')
        .send(
          `{"updatedAt":"${c.updatedAt}","documents":{"expiries":{},"details":{"__proto__":"x"},` +
            `"notifyEmployee":true,"reminderDays":[30],"reminderTo":["HR"]}}`,
        );
      expect([200, 400]).toContain(polluting.status);
      if (polluting.status === 200) expect(Object.keys(polluting.body.documents.details)).toEqual([]);
      expect(Object.getPrototypeOf(polluting.body.documents ?? {})).toBe(Object.prototype);
      await write('hr', 'patch', `/${c.id}`, { updatedAt: c.updatedAt, step: 11 }).expect(400);
      await write('hr', 'patch', `/${randomUUID()}`, { updatedAt: c.updatedAt }).expect(404);
      await get('hr', '/not-a-uuid').expect(400);
    });
  });

  describe('salary preview (BR-ONB-007)', () => {
    it('gives the UAE figures for typed lines, saving nothing', async () => {
      const c = await byHand();
      const p = (
        await write('hr', 'post', `/${c.id}/salary-preview`, {
          earnings: [
            { label: 'Basic Salary', amount: '9000' },
            { label: 'Accommodation Allowance', amount: '3000' },
          ],
          deductions: [],
          pfFullWage: false,
        }).expect(200)
      ).body;
      expect(p.figures).toMatchObject({ total: 12000, iloe: 5, pensionEmployee: 0 });
      expect(p.netPay).toBe(12000);
      expect((await get('hr', `/${c.id}`).expect(200)).body.salary.earnings).toEqual([]);
    });
  });

  describe('discard (D14)', () => {
    it('your own with Edit; someone else’s needs Delete; the answers are wiped and the case leaves the list', async () => {
      const mine = await byHand('officeAdmin', 'Own Draft');
      await write('officeAdmin', 'delete', `/${mine.id}?updatedAt=${encodeURIComponent(mine.updatedAt)}`).expect(204);

      const hrs = await byHand('hr', 'Someone Else');
      expect(
        (await write('officeAdmin', 'delete', `/${hrs.id}?updatedAt=${encodeURIComponent(hrs.updatedAt)}`).expect(403))
          .body.code,
      ).toBe('onboarding.discard_not_allowed');
      await write('superAdmin', 'delete', `/${hrs.id}?updatedAt=${encodeURIComponent(hrs.updatedAt)}`).expect(204);

      const gone = (await get('hr', `/${hrs.id}`).expect(200)).body;
      expect(gone).toMatchObject({ status: 'DISCARDED', personal: {}, viewer: { edit: false, discard: false } });
      expect(gone.history.at(-1).action).toBe('discarded');
      const list = (await get('hr', '?q=Someone%20Else&pageSize=100').expect(200)).body;
      expect(list.items.some((r: { id: string }) => r.id === hrs.id)).toBe(false);
      const discarded = (await get('hr', '?status=DISCARDED&q=Someone%20Else&pageSize=100').expect(200)).body;
      expect(discarded.items.some((r: { id: string }) => r.id === hrs.id)).toBe(true);

      expect(
        (await write('hr', 'delete', `/${hrs.id}?updatedAt=${encodeURIComponent(gone.updatedAt)}`).expect(409)).body
          .code,
      ).toBe('onboarding.not_draft');
      await write('employee', 'delete', `/${hrs.id}?updatedAt=${encodeURIComponent(gone.updatedAt)}`).expect(403);
    });
  });

  describe('list and summary', () => {
    it('lists every location and counts the tiles', async () => {
      const before = (await get('hr', '/summary').expect(200)).body;
      const c = await byHand('hr', `Tile ${randomUUID().slice(0, 8)}`);
      await write('hr', 'patch', `/${c.id}`, {
        updatedAt: c.updatedAt,
        employment: { joiningDate: future(5) },
      }).expect(200);
      const after = (await get('hr', '/summary').expect(200)).body;
      expect(after.inProgress - before.inProgress).toBe(1);
      expect(after.startingIn30Days - before.startingIn30Days).toBe(1);

      const list = (await get('officeAdmin', `?q=${encodeURIComponent(c.name)}`).expect(200)).body;
      expect(list.items).toEqual([expect.objectContaining({ id: c.id, code: c.code, joiningDate: future(5) })]);
      await get('hr', '?status=NOPE').expect(400);
    });
  });
});
