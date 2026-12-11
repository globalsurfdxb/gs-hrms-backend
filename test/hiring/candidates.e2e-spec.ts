import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createTestApp } from '../app.js';
import { hiringWorld, type Who } from './hiring-fixtures.js';

/* Candidates (hiring step 3): add (optionally onto an open job), duplicate check, add to another job, tags, notes,
   salary rules, and access for HR / Super Admin only. */
describe('Candidates API', () => {
  let app: INestApplication<App>;
  let w: Awaited<ReturnType<typeof hiringWorld>>;
  let openJob: { id: string; code: string };

  beforeAll(async () => {
    app = await createTestApp();
    w = await hiringWorld(app);
    openJob = await w.job();
  });
  afterAll(() => app.close());

  it('adds a candidate onto an open job, with the application, location, note and an audit row without salary', async () => {
    const res = await w
      .send('hr', 'post', '/candidates', {
        ...w.candidate({ email: `Priya.${randomUUID()}@Example.com` }),
        jobId: openJob.id,
        currentSalary: '9000',
        expectedSalary: '11000.50',
        tags: ['Shortlisted', ' shortlisted ', 'Fortinet NSE4'],
        cvName: 'Priya_Nair_CV.pdf',
        note: 'Strong SD-WAN background.',
      })
      .expect(201);
    const c = res.body;
    expect(c.email).toBe(c.email.toLowerCase());
    expect(c).toMatchObject({
      location: { id: 'Dubai' },
      tags: ['Shortlisted', 'Fortinet NSE4'],
      cvName: 'Priya_Nair_CV.pdf',
      currentSalary: { amount: '9000.00', currency: 'AED' },
      expectedSalary: { amount: '11000.50', currency: 'AED' },
      viewer: { canEdit: true, canAddApplication: true, canSeeSalary: true },
    });
    expect(c.notes).toHaveLength(1);
    expect(c.applications).toHaveLength(1);
    expect(c.applications[0]).toMatchObject({ job: { id: openJob.id }, stage: 'APPLIED', exit: null });
    expect(c.applications[0].history).toMatchObject([{ from: null, to: 'APPLIED' }]);

    const audit = await w.prisma.auditLog.findFirstOrThrow({ where: { entityType: 'candidate', entityId: c.id } });
    expect(audit.action).toBe('candidate.created');
    // Q10: field names only — nothing personal outlives a removal in the append-only audit log.
    expect(audit.after).toMatchObject({
      fields: expect.arrayContaining(['name', 'email', 'currentSalary']),
      source: 'LINKEDIN',
    });
    expect(JSON.stringify(audit.after)).not.toContain(c.email);
    expect(JSON.stringify(audit.after)).not.toContain('9000');

    // Viewing a record with salary is audited.
    await w.as.hr.get(`/api/hiring/candidates/${c.id}`).expect(200);
    const viewed = await w.prisma.auditLog.count({ where: { entityId: c.id, action: 'candidate.salary_viewed' } });
    expect(viewed).toBe(1);
  });

  it('shows the agency in the candidates list', async () => {
    const job = await w.job();
    const body = w.candidate({ jobId: job.id, source: 'AGENCY', agency: 'TalentHub' });
    await w.send('hr', 'post', '/candidates', body).expect(201);
    const list = (await w.as.hr.get(`/api/hiring/candidates?q=${encodeURIComponent(body.email)}`).expect(200)).body;
    expect(list.items).toEqual([expect.objectContaining({ email: body.email, agency: 'TalentHub' })]);
  });

  it('refuses a duplicate by email or phone and points at the existing candidate (BR-HIR-007)', async () => {
    const body = w.candidate({ locationId: 'Dubai' });
    const first = (await w.send('hr', 'post', '/candidates', body).expect(201)).body;

    const byEmail = await w
      .send('hr', 'post', '/candidates', w.candidate({ locationId: 'Dubai', email: body.email.toUpperCase() }))
      .expect(409);
    expect(byEmail.body).toMatchObject({ code: 'candidate.duplicate', details: { candidateId: first.id } });
    const digits = body.phone.replace(/\D/g, '').slice(-9);
    const byPhone = await w
      .send('hr', 'post', '/candidates', w.candidate({ locationId: 'Dubai', phone: `00971-${digits}` }))
      .expect(409);
    expect(byPhone.body.details.candidateId).toBe(first.id);

    const found = await w.as.hr
      .get('/api/hiring/candidates/duplicates')
      .query({ email: body.email, phone: '' })
      .expect(200);
    expect(found.body.map((d: { id: string }) => d.id)).toEqual([first.id]);
  });

  it('validates the input and refuses jobs that are not open', async () => {
    const code = async (patch: Record<string, unknown>, status = 400) =>
      (await w.send('hr', 'post', '/candidates', w.candidate({ locationId: 'Dubai', ...patch })).expect(status)).body
        .code;
    expect(await code({ consent: false })).toBe('candidate.consent_required');
    expect(await code({ source: 'EMPLOYEE_REFERRAL' })).toBe('candidate.referrer_required');
    expect(await code({ source: 'AGENCY' })).toBe('candidate.agency_required');
    expect(await code({ locationId: undefined })).toBe('candidate.location_required');
    expect(await code({ cvName: '../../etc/passwd' })).toBe('request.invalid');
    expect(await code({ employeeId: 'x' })).toBe('request.invalid');
    const draft = await w.job(false);
    expect(await code({ jobId: draft.id }, 409)).toBe('application.job_not_open');
    expect(await code({ jobId: randomUUID() }, 404)).toBe('job.not_found');
  });

  it('adds an existing candidate to another open job once (BR-HIR-008)', async () => {
    const c = (await w.send('hr', 'post', '/candidates', w.candidate({ jobId: openJob.id })).expect(201)).body;
    const other = await w.job();
    const applied = await w
      .send('superAdmin', 'post', `/candidates/${c.id}/applications`, { jobId: other.id })
      .expect(201);
    expect(applied.body).toMatchObject({ stage: 'APPLIED', job: { id: other.id }, candidate: { id: c.id } });
    const again = await w.send('hr', 'post', `/candidates/${c.id}/applications`, { jobId: other.id }).expect(409);
    expect(again.body.code).toBe('application.already_applied');

    const list = await w.as.hr.get('/api/hiring/candidates').query({ jobId: other.id }).expect(200);
    expect(list.body.items.map((x: { id: string }) => x.id)).toEqual([c.id]);
    expect(list.body.items[0]).not.toHaveProperty('currentSalary');
  });

  it('replaces tags and appends notes, which the database keeps append-only', async () => {
    const c = (await w.send('hr', 'post', '/candidates', w.candidate({ locationId: 'Kochi' })).expect(201)).body;
    expect(c.location.id).toBe('Kochi');
    const tagged = await w
      .send('hr', 'put', `/candidates/${c.id}/tags`, { tags: ['Java', ' java ', 'Remote'] })
      .expect(200);
    expect(tagged.body.tags).toEqual(['Java', 'Remote']);
    const noted = await w
      .send('hr', 'post', `/candidates/${c.id}/notes`, { text: ' Asked for 45 days notice. ' })
      .expect(201);
    expect(noted.body.notes[0]).toMatchObject({ text: 'Asked for 45 days notice.', by: { id: w.id.hr } });

    const where = { candidateId: c.id };
    await expect(w.prisma.candidateNote.updateMany({ where, data: { text: 'x' } })).rejects.toThrow(/append-only/);
    await expect(w.prisma.candidateNote.deleteMany({ where })).rejects.toThrow(/append-only/);
    const actions = (await w.prisma.auditLog.findMany({ where: { entityId: c.id }, orderBy: { at: 'asc' } })).map(
      (a) => a.action,
    );
    expect(actions).toEqual(['candidate.created', 'candidate.tags_changed', 'candidate.note_added']);
  });

  it('counts candidates for the Candidates page and filters by how an application was closed out', async () => {
    const counts = async () => (await w.as.hr.get('/api/hiring/candidates/summary?locationId=Dubai').expect(200)).body;
    const before = await counts();
    const job = await w.job();
    const add = async (body: Record<string, unknown>) =>
      (await w.send('hr', 'post', '/candidates', w.candidate(body)).expect(201)).body;
    const [moved, rejected, hired] = [
      await add({ jobId: job.id }),
      await add({ jobId: job.id }),
      await add({ jobId: job.id }),
    ];
    await add({ locationId: 'Dubai' }); // talent pool: counted, no application
    await add({ locationId: 'Kochi' }); // another location: not counted
    const appOf = (c: { applications: { id: string }[] }) => c.applications[0].id;
    await w.send('hr', 'post', `/applications/${appOf(moved)}/move`, { stage: 'SCREENING' }).expect(200);
    await w
      .send('hr', 'post', `/applications/${appOf(rejected)}/exit`, { exit: 'REJECTED', reason: 'Skills mismatch' })
      .expect(200);
    // HIRED comes only from an accepted offer (step 5), so the test sets it directly.
    await w.prisma.application.update({ where: { id: appOf(hired) }, data: { stage: 'HIRED' } });

    expect(await counts()).toEqual({
      total: before.total + 4,
      inPipeline: before.inPipeline + 1,
      hired: before.hired + 1,
      rejected: before.rejected + 1,
    });

    const ids = async (query: Record<string, string>) =>
      (
        await w.as.hr
          .get('/api/hiring/candidates')
          .query({ jobId: job.id, ...query })
          .expect(200)
      ).body.items
        .map((c: { id: string }) => c.id)
        .sort();
    expect(await ids({ exit: 'REJECTED' })).toEqual([rejected.id]);
    expect(await ids({ stage: 'APPLIED', exit: 'REJECTED' })).toEqual([rejected.id]);
    expect(await ids({ stage: 'APPLIED' })).toEqual([]);
    expect(await ids({ stage: 'SCREENING' })).toEqual([moved.id]);
    expect(await ids({ stage: 'HIRED' })).toEqual([hired.id]);
    expect(await ids({ exit: 'WITHDRAWN' })).toEqual([]);
    await w.as.hr.get('/api/hiring/candidates?exit=GONE').expect(400);
  });

  it.each(['teamLead', 'officeAdmin', 'employee'] as Who[])('gives %s no access to candidates', async (who) => {
    const c = (await w.send('hr', 'post', '/candidates', w.candidate({ locationId: 'Dubai' })).expect(201)).body;
    await w.as[who].get('/api/hiring/candidates').expect(403);
    await w.as[who].get('/api/hiring/candidates/summary').expect(403);
    await w.as[who].get(`/api/hiring/candidates/${c.id}`).expect(403);
    await w.as[who].get('/api/hiring/candidates/duplicates').query({ email: c.email }).expect(403);
    await w.send(who, 'post', '/candidates', w.candidate({ locationId: 'Dubai' })).expect(403);
    await w.send(who, 'post', `/candidates/${c.id}/applications`, { jobId: openJob.id }).expect(403);
    await w.send(who, 'put', `/candidates/${c.id}/tags`, { tags: ['x'] }).expect(403);
    await w.send(who, 'post', `/candidates/${c.id}/notes`, { text: 'x' }).expect(403);
    await w.send(who, 'patch', `/candidates/${c.id}`, { updatedAt: c.updatedAt, noticeDays: 1 }).expect(403);
  });

  describe('correcting a candidate (BR-HIR-047, Q17)', () => {
    const mail = (
      candidateId: string,
      status: 'DRAFT' | 'QUEUED' | 'SENT',
      to: { name: string; email: string },
      linksCipher: string | null = null,
    ) =>
      w.prisma.mailMessage.create({
        data: {
          candidateId,
          trigger: linksCipher ? 'OFFER_SENT' : 'APPLIED',
          status,
          linksCipher,
          fromName: 'GS Careers',
          fromAddress: 'careers@example.com',
          toName: to.name,
          toAddress: to.email,
          subject: 'Thank you for applying',
          body: 'Hello',
          createdByLabel: 'test',
        },
      });

    it('HR fixes contact details and salary; unsent emails follow; the audit names fields only', async () => {
      const c = (
        await w
          .send('hr', 'post', '/candidates', {
            ...w.candidate({ jobId: openJob.id }),
            currentSalary: '9000',
            cvName: 'cv.pdf',
          })
          .expect(201)
      ).body;
      const draft = await mail(c.id, 'DRAFT', c);
      const sent = await mail(c.id, 'SENT', c);
      // An offer email still queued, with the candidate's private link (security check M1).
      const offerMail = await mail(c.id, 'QUEUED', c, 'v1.sealed-link');
      const email = `fixed.${randomUUID()}@example.com`;
      const fixed = (
        await w
          .send('hr', 'patch', `/candidates/${c.id}`, {
            updatedAt: c.updatedAt,
            name: 'Priya  Nair-Menon',
            email: email.toUpperCase(),
            currentSalary: '9500',
            cvName: null,
          })
          .expect(200)
      ).body;
      expect(fixed).toMatchObject({
        name: 'Priya Nair-Menon',
        email,
        currentSalary: { amount: '9500.00' },
        cvName: null,
        tags: c.tags,
        location: c.location,
      });
      expect(await w.prisma.mailMessage.findUniqueOrThrow({ where: { id: draft.id } })).toMatchObject({
        toName: 'Priya Nair-Menon',
        toAddress: email,
      });
      expect(await w.prisma.mailMessage.findUniqueOrThrow({ where: { id: sent.id } })).toMatchObject({
        toAddress: c.email,
      });
      // The signing link is never sent to the new address: that email is skipped, its link gone.
      expect(await w.prisma.mailMessage.findUniqueOrThrow({ where: { id: offerMail.id } })).toMatchObject({
        status: 'SKIPPED',
        errorCode: 'mail.recipient_changed',
        linksCipher: null,
        toAddress: c.email,
      });
      expect(await w.prisma.auditLog.count({ where: { entityId: offerMail.id, action: 'mail.superseded' } })).toBe(1);
      const audit = await w.prisma.auditLog.findFirstOrThrow({
        where: { entityId: c.id, action: 'candidate.updated' },
        select: { before: true, after: true },
      });
      expect(audit.after).toEqual({
        fields: ['name', 'email', 'currentSalary', 'cvName'],
        unsentEmailsRedirected: 1,
        linkEmailsSkipped: 1,
      });
      // The response showed salary: a salary view is audited, as on GET (security check L1).
      expect(await w.prisma.auditLog.count({ where: { entityId: c.id, action: 'candidate.salary_viewed' } })).toBe(1);
      expect(JSON.stringify(audit)).not.toMatch(/9500|fixed\./);

      // The version read is now stale.
      const stale = await w.send('hr', 'patch', `/candidates/${c.id}`, { updatedAt: c.updatedAt, noticeDays: 10 });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('candidate.changed');
      // Nothing to change: no new audit row.
      await w.send('hr', 'patch', `/candidates/${c.id}`, { updatedAt: fixed.updatedAt, name: fixed.name }).expect(200);
      expect(await w.prisma.auditLog.count({ where: { entityId: c.id, action: 'candidate.updated' } })).toBe(1);
    });

    it('the adding rules apply: duplicates (not themselves), referrer, agency, unknown fields', async () => {
      const a = (await w.send('hr', 'post', '/candidates', w.candidate({ locationId: 'Dubai' })).expect(201)).body;
      const b = (await w.send('hr', 'post', '/candidates', w.candidate({ locationId: 'Dubai' })).expect(201)).body;
      const dup = await w.send('hr', 'patch', `/candidates/${b.id}`, { updatedAt: b.updatedAt, email: a.email });
      expect(dup.status).toBe(409);
      expect(dup.body).toMatchObject({ code: 'candidate.duplicate', details: { candidateId: a.id } });
      await w.send('hr', 'patch', `/candidates/${b.id}`, { updatedAt: b.updatedAt, phone: ` ${b.phone} ` }).expect(200);
      const now = (await w.as.hr.get(`/api/hiring/candidates/${b.id}`).expect(200)).body;
      const v = { updatedAt: now.updatedAt };
      expect(
        (await w.send('hr', 'patch', `/candidates/${b.id}`, { ...v, source: 'EMPLOYEE_REFERRAL' }).expect(400)).body
          .code,
      ).toBe('candidate.referrer_required');
      expect(
        (await w.send('hr', 'patch', `/candidates/${b.id}`, { ...v, source: 'AGENCY' }).expect(400)).body.code,
      ).toBe('candidate.agency_required');
      await w.send('hr', 'patch', `/candidates/${b.id}`, { ...v, locationId: 'Kochi' }).expect(400);
      await w.send('hr', 'patch', `/candidates/${b.id}`, { ...v, consent: false }).expect(400);
      const ref = (
        await w
          .send('hr', 'patch', `/candidates/${b.id}`, { ...v, source: 'EMPLOYEE_REFERRAL', referrerId: w.id.employee })
          .expect(200)
      ).body;
      expect(ref).toMatchObject({ source: 'EMPLOYEE_REFERRAL', referrer: { id: w.id.employee } });
    });

    it('a recruiter corrects only candidates on their own jobs (BR-HIR-022)', async () => {
      const own = await w.job(true, 'recruiter');
      const mine = (await w.send('hr', 'post', '/candidates', w.candidate({ jobId: own.id })).expect(201)).body;
      const other = (await w.send('hr', 'post', '/candidates', w.candidate({ locationId: 'Dubai' })).expect(201)).body;
      await w
        .send('recruiter', 'patch', `/candidates/${mine.id}`, { updatedAt: mine.updatedAt, noticeDays: 15 })
        .expect(200);
      await w
        .send('recruiter', 'patch', `/candidates/${other.id}`, { updatedAt: other.updatedAt, noticeDays: 15 })
        .expect(404);
    });
  });

  it('returns 404 for an unknown candidate', async () => {
    await w.as.hr.get(`/api/hiring/candidates/${randomUUID()}`).expect(404);
    await w
      .send('hr', 'patch', `/candidates/${randomUUID()}`, { updatedAt: new Date().toISOString(), noticeDays: 1 })
      .expect(404);
    await w.send('hr', 'post', `/candidates/${randomUUID()}/notes`, { text: 'x' }).expect(404);
  });
});
