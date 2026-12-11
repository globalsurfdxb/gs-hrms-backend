import { randomBytes, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { probationEnd } from '../../src/modules/onboarding/domain/submit.rules.js';
import { createTestApp, ORIGIN } from '../app.js';
import { hiringWorld, type Who } from '../hiring/hiring-fixtures.js';
import { acceptedOffer, completeUaeDraft, future } from './onboarding-fixtures.js';

/* Onboarding O1b (spec onboarding-offboarding.md §4–5, D2/D6/D7/D14): submit creates the employee and links the offer,
   approve makes them ACTIVE with the requested role, send back / resubmit, and Hiring's withdraw acceptance discards a
   draft. e2e runs share one database, so every case and employee here is the test's own (unique emails). */
describe('Onboarding submit and approval API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let roleId: Record<string, string>;

  const get = (who: Who, path = '') => w.as[who].get(`/api/onboarding${path}`);
  const post = (who: Who, path: string, body?: object) =>
    w.as[who].post(`/api/onboarding${path}`).set('Origin', ORIGIN).send(body);
  const patch = (who: Who, id: string, body: object) =>
    w.as[who].patch(`/api/onboarding/${id}`).set('Origin', ORIGIN).send(body);

  /** A by-hand Dubai case with every step filled in (as HR); `employment` patches the employment step. */
  async function readyCase(employment: object = {}) {
    const tag = randomBytes(4).toString('hex');
    const c = (await post('hr', '', { locationId: 'Dubai', name: 'Zayd Rahman' }).expect(201)).body;
    const draft = await completeUaeDraft(w, tag);
    const saved = (
      await patch('hr', c.id, {
        updatedAt: c.updatedAt,
        step: 10,
        ...draft,
        employment: { ...draft.employment, ...employment },
      }).expect(200)
    ).body;
    return { ...saved, tag };
  }

  const submitted = async (employment: object = {}, who: Who = 'hr') => {
    const c = await readyCase(employment);
    return (await post(who, `/${c.id}/submit`, { updatedAt: c.updatedAt }).expect(200)).body;
  };

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
    const roles = (await w.as.superAdmin.get('/api/iam/roles').expect(200)).body as { id: string; name: string }[];
    roleId = Object.fromEntries(roles.map((r) => [r.name, r.id]));
  });

  afterAll(async () => {
    await app.close();
  });

  describe('submit (BR-ONB-010/011/012)', () => {
    it('lists what is missing, by wizard step, and creates nothing', async () => {
      const c = (await post('hr', '', { locationId: 'Dubai', name: 'Half Done' }).expect(201)).body;
      const res = (await post('hr', `/${c.id}/submit`, { updatedAt: c.updatedAt }).expect(400)).body;
      expect(res.code).toBe('onboarding.incomplete');
      const fields = res.details.problems.map((p: { field: string }) => p.field);
      expect(fields).toEqual(
        expect.arrayContaining([
          'personal.dob',
          'employment.workEmail',
          'identity.passportNumber',
          'bank.accountNumber',
        ]),
      );
      expect(res.details.problems[0].step).toBe(1);
      expect((await get('hr', `/${c.id}`).expect(200)).body).toMatchObject({ status: 'DRAFT', employee: null });
    });

    it('creates the employee (ONBOARDING, role Employee, GS-NNN) with the whole record, encrypted secrets and salary', async () => {
      const c = await readyCase();
      const s = (await post('hr', `/${c.id}/submit`, { updatedAt: c.updatedAt }).expect(200)).body;
      expect(s).toMatchObject({
        status: 'PENDING_APPROVAL',
        employee: { employeeCode: expect.stringMatching(/^GS-\d{3,}$/), status: 'ONBOARDING' },
        submittedBy: { id: w.id.hr },
        viewer: { decide: false, edit: false, discard: false },
      });
      expect(s.history.at(-1)).toMatchObject({
        action: 'submitted',
        note: `Employee ${s.employee.employeeCode} created`,
      });

      const e = await w.prisma.employee.findUniqueOrThrow({
        where: { id: s.employee.id },
        include: {
          role: true,
          profile: true,
          identityBank: true,
          salaryComponents: true,
          emergencyContacts: true,
          education: true,
        },
      });
      expect(e).toMatchObject({
        fullName: 'Zayd Rahman',
        email: `zayd.${c.tag}@gs-it.ae`,
        employmentStatus: 'ONBOARDING',
        employmentType: 'PERMANENT',
        reportingManagerId: w.id.teamLead,
        role: { name: 'Employee' },
      });
      expect(e.profile).toMatchObject({
        personalMobile: '+971 501234567',
        extension: '201',
        totalExperience: '4.5 years',
      });
      expect(e.profile!.probationEnd!.toISOString().slice(0, 10)).toBe(probationEnd(future(20)));
      expect(e.identityBank!.passportNumberEnc).toMatch(/^v1\./);
      expect(e.identityBank!.accountNumberEnc).toMatch(/^v1\./);
      expect(e.salaryComponents.map((l) => [l.kind, l.label, l.amount.toFixed(2)])).toEqual([
        ['EARNING', 'Basic Salary', '9000.00'],
        ['EARNING', 'Accommodation Allowance', '3000.00'],
      ]);
      expect(e.emergencyContacts).toHaveLength(1);
      expect(e.education[0]).toMatchObject({ startYear: 2012, endYear: 2016 });

      const audits = await w.prisma.auditLog.findMany({
        where: { entityId: { in: [c.id, s.employee.id] } },
        select: { action: true, before: true, after: true },
      });
      expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['employee.created', 'onboarding.submitted']));
      expect(JSON.stringify(audits)).not.toMatch(/AE\d{21}|9000|Zayd/);

      // Submitted: no more saves, no discard, no second submit.
      await patch('hr', c.id, { updatedAt: s.updatedAt, step: 10 }).expect(409);
      await w.as.hr
        .delete(`/api/onboarding/${c.id}?updatedAt=${encodeURIComponent(s.updatedAt)}`)
        .set('Origin', ORIGIN)
        .expect(409);
      expect((await post('hr', `/${c.id}/submit`, { updatedAt: s.updatedAt }).expect(409)).body.code).toBe(
        'onboarding.not_draft',
      );
    });

    it('refuses a work email another employee has', async () => {
      const first = await submitted();
      const taken = (await w.prisma.employee.findUniqueOrThrow({ where: { id: first.employee.id } })).email;
      const twin = await readyCase({ workEmail: taken.toUpperCase() });
      const res = (await post('hr', `/${twin.id}/submit`, { updatedAt: twin.updatedAt }).expect(400)).body;
      expect(res.details.problems).toEqual([expect.objectContaining({ step: 2, field: 'employment.workEmail' })]);
    });
  });

  describe('approve, send back, resubmit (BR-ONB-005/006/013/014, D2/D6)', () => {
    it('the submitter cannot decide; someone else approves: the employee is ACTIVE and the answers leave the case', async () => {
      const s = await submitted();
      expect((await post('hr', `/${s.id}/approve`, { updatedAt: s.updatedAt }).expect(403)).body.code).toBe(
        'onboarding.own_submission',
      );
      const seen = (await get('superAdmin', `/${s.id}`).expect(200)).body;
      expect(seen.viewer).toMatchObject({ decide: true, approve: true });

      // Security check O1b M2: the joiner cannot sign in until a second person has approved them.
      const signIn = () =>
        request(app.getHttpServer())
          .post('/api/auth/dev/login')
          .set('Origin', ORIGIN)
          .send({ employeeCode: s.employee.employeeCode });
      expect((await signIn().expect(403)).body.code).toBe('auth.no_access');
      const a = (await post('superAdmin', `/${s.id}/approve`, { updatedAt: s.updatedAt, note: 'All good' }).expect(200))
        .body;
      expect(a).toMatchObject({
        status: 'APPROVED',
        decidedBy: { id: w.id.superAdmin },
        decisionNote: 'All good',
        employee: { status: 'ACTIVE' },
        personal: {},
        identity: {},
        salary: { earnings: [] },
      });
      const row = await w.prisma.onboarding.findUniqueOrThrow({ where: { id: s.id } });
      expect(JSON.stringify(row.draft)).not.toMatch(/v1\.|Zayd/);
      await signIn().expect(204);
      expect((await post('superAdmin', `/${s.id}/approve`, { updatedAt: a.updatedAt }).expect(409)).body.code).toBe(
        'onboarding.not_pending',
      );
    });

    it('send back needs a note; the case is edited and resubmitted, and the employee record follows', async () => {
      const s = await submitted();
      await post('superAdmin', `/${s.id}/send-back`, { updatedAt: s.updatedAt }).expect(400);
      const back = (
        await post('superAdmin', `/${s.id}/send-back`, { updatedAt: s.updatedAt, note: 'Extension is wrong' }).expect(
          200,
        )
      ).body;
      expect(back).toMatchObject({
        status: 'SENT_BACK',
        decisionNote: 'Extension is wrong',
        viewer: { edit: true, resubmit: true },
      });

      const fixed = (
        await patch('hr', s.id, {
          updatedAt: back.updatedAt,
          employment: { ...back.employment, extension: '305' },
        }).expect(200)
      ).body;
      // Office Admin resubmits: now the submitter, so HR may decide (and Office Admin may not).
      const again = (await post('officeAdmin', `/${s.id}/resubmit`, { updatedAt: fixed.updatedAt }).expect(200)).body;
      expect(again).toMatchObject({ status: 'PENDING_APPROVAL', submittedBy: { id: w.id.officeAdmin } });
      const profile = await w.prisma.employeeProfile.findUniqueOrThrow({ where: { employeeId: s.employee.id } });
      expect(profile.extension).toBe('305');
      // The identity row was rewritten from the draft — still encrypted (Office Admin never saw it).
      const ib = await w.prisma.employeeIdentityBank.findUniqueOrThrow({ where: { employeeId: s.employee.id } });
      expect(ib.passportNumberEnc).toMatch(/^v1\./);
      await post('officeAdmin', `/${s.id}/approve`, { updatedAt: again.updatedAt }).expect(403);
      // BR-ONB-014 (security check O1b M1): HR filled the case in, so HR may not approve it — only send it back.
      expect((await get('hr', `/${s.id}`).expect(200)).body.viewer).toMatchObject({ decide: true, approve: false });
      expect((await post('hr', `/${s.id}/approve`, { updatedAt: again.updatedAt }).expect(403)).body.code).toBe(
        'onboarding.own_changes',
      );
      await post('superAdmin', `/${s.id}/approve`, { updatedAt: again.updatedAt }).expect(200);
    });

    it('the requested role: only someone holding all its permissions; HR or Super Admin only by a Super Admin', async () => {
      // Team Lead role: Office Admin lacks the Team scope permissions (BR-IAM-006).
      const lead = await submitted({ roleId: roleId['Team Lead'] });
      expect(lead.requestedRole).toMatchObject({ name: 'Team Lead' });
      expect(
        (await post('officeAdmin', `/${lead.id}/approve`, { updatedAt: lead.updatedAt }).expect(403)).body.code,
      ).toBe('role.assign_exceeds_own');
      await post('superAdmin', `/${lead.id}/approve`, { updatedAt: lead.updatedAt }).expect(200);
      const e = await w.prisma.employee.findUniqueOrThrow({ where: { id: lead.employee.id }, include: { role: true } });
      expect(e).toMatchObject({ employmentStatus: 'ACTIVE', role: { name: 'Team Lead' } });

      // HR role: HR holds its permissions, but a privileged role needs a Super Admin (BR-ONB-013).
      const hrJoiner = await submitted({ roleId: roleId.HR }, 'officeAdmin');
      expect(
        (await post('hr', `/${hrJoiner.id}/approve`, { updatedAt: hrJoiner.updatedAt }).expect(403)).body.code,
      ).toBe('onboarding.privileged_role');
      await post('superAdmin', `/${hrJoiner.id}/approve`, { updatedAt: hrJoiner.updatedAt }).expect(200);
    });

    it('an onboarding that does not exist is a 404 on every action', async () => {
      const id = randomUUID();
      const updatedAt = new Date().toISOString();
      for (const action of ['submit', 'approve', 'resubmit']) {
        await post('superAdmin', `/${id}/${action}`, { updatedAt }).expect(404);
      }
      await post('superAdmin', `/${id}/send-back`, { updatedAt, note: 'x' }).expect(404);
    });

    it('roles without Onboarding get 403 on every decision', async () => {
      const s = await submitted();
      for (const who of ['employee', 'teamLead', 'recruiter'] as Who[]) {
        await post(who, `/${s.id}/submit`, { updatedAt: s.updatedAt }).expect(403);
        await post(who, `/${s.id}/approve`, { updatedAt: s.updatedAt }).expect(403);
        await post(who, `/${s.id}/send-back`, { updatedAt: s.updatedAt, note: 'x' }).expect(403);
        await post(who, `/${s.id}/resubmit`, { updatedAt: s.updatedAt }).expect(403);
      }
    });
  });

  describe('the offer (BR-ONB-015, BR-ONB-009)', () => {
    it('submit links the accepted offer to the new employee; the acceptance can no longer be withdrawn', async () => {
      const offer = await acceptedOffer(w);
      const c = (await post('hr', '', { offerId: offer.offerId }).expect(201)).body;
      const draft = await completeUaeDraft(w, randomBytes(4).toString('hex'));
      const ready = (
        await patch('hr', c.id, {
          updatedAt: c.updatedAt,
          ...draft,
          employment: { ...draft.employment, joiningDate: c.employment.joiningDate },
        }).expect(200)
      ).body;
      const s = (await post('hr', `/${c.id}/submit`, { updatedAt: ready.updatedAt }).expect(200)).body;
      const o = await w.prisma.offer.findUniqueOrThrow({ where: { id: offer.offerId } });
      expect(o.employeeId).toBe(s.employee.id);
      expect(await w.prisma.auditLog.count({ where: { entityId: offer.offerId, action: 'offer.hire_linked' } })).toBe(
        1,
      );
      // BR-HIR-018: the offer names the employee ("Hired as"), and the job's history says who joined from it.
      const shown = (await w.as.hr.get(`/api/hiring/offers/${offer.offerId}`).expect(200)).body;
      expect(shown.employee).toEqual({
        id: s.employee.id,
        employeeCode: s.employee.employeeCode,
        name: expect.any(String),
      });
      const app = await w.prisma.application.findFirstOrThrow({ where: { offer: { id: offer.offerId } } });
      const events = await w.prisma.jobEvent.findMany({ where: { jobId: app.jobId }, orderBy: { at: 'asc' } });
      expect(events.at(-1)?.text).toBe(`Onboarding started for ${shown.employee.name} (${s.employee.employeeCode})`);
      await w
        .send('hr', 'post', `/offers/${offer.offerId}/withdraw-acceptance`, { reason: 'Changed mind' })
        .expect(409);
      // No longer a ready offer.
      const ready2 = (await get('hr', '/ready-offers').expect(200)).body.items;
      expect(ready2.some((r: { offerId: string }) => r.offerId === offer.offerId)).toBe(false);
    });

    it('withdrawing the acceptance discards the offer’s draft in the same transaction', async () => {
      const offer = await acceptedOffer(w);
      const c = (await post('hr', '', { offerId: offer.offerId }).expect(201)).body;
      await w
        .send('hr', 'post', `/offers/${offer.offerId}/withdraw-acceptance`, { reason: 'Counter-offer' })
        .expect(200);
      const gone = (await get('hr', `/${c.id}`).expect(200)).body;
      expect(gone).toMatchObject({ status: 'DISCARDED', personal: {} });
      expect(gone.history.at(-1)).toMatchObject({ action: 'discarded', note: expect.stringMatching(/backed out/) });
    });
  });
});
