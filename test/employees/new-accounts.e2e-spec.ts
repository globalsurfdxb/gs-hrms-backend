import { randomBytes, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { createTestApp, ORIGIN, PERSONA, signInAs } from '../app.js';

type Who = 'superAdmin' | 'hr' | 'employee';
type Agent = Awaited<ReturnType<typeof signInAs>>;

/* POST /api/accounts (BR-EMP-012, BR-AUTH-004): an admin makes a new person an account with a password. Every account
   the test makes uses a fictional example.com address with a random tag and is deleted afterwards. */
describe('New sign-in accounts', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const as = {} as Record<Who, Agent>;
  const tag = randomBytes(3).toString('hex');
  const emails: string[] = [];
  let roleId: Record<string, string>;
  let companyId: string;

  const email = (name: string) => {
    const e = `${name}-${tag}@example.com`;
    emails.push(e);
    return e;
  };
  const body = (over: object) => ({
    fullName: `TEST – delete ${tag}`,
    roleId: roleId.Employee,
    locationId: 'Dubai',
    companyId,
    ...over,
  });
  const create = (who: Who, b: object) => as[who].post('/api/accounts').set('Origin', ORIGIN).send(b);
  const signIn = (e: string, password: string) => {
    const agent = request.agent(app.getHttpServer());
    return { agent, res: agent.post('/api/auth/password-login').set('Origin', ORIGIN).send({ email: e, password }) };
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    for (const who of ['superAdmin', 'hr', 'employee'] as const) as[who] = await signInAs(app, PERSONA[who]);
    const roles = (await as.superAdmin.get('/api/iam/roles').expect(200)).body as { id: string; name: string }[];
    roleId = Object.fromEntries(roles.map((r) => [r.name, r.id]));
    companyId = (await prisma.company.findUniqueOrThrow({ where: { shortCode: 'GSIT' } })).id;
  });
  afterAll(async () => {
    await prisma.employee.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  });

  it('makes an ACTIVE employee with a generated password that signs in, audited without the password', async () => {
    const e = email('acc-hr');
    const res = await create('superAdmin', body({ email: e.toUpperCase(), roleId: roleId.HR })).expect(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ email: e, role: 'HR', employmentStatus: 'ACTIVE' });
    expect(res.body.employeeCode).toMatch(/^GS-\d{3,}$/);
    expect(res.body.generatedPassword).toMatch(/^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);

    const row = await prisma.employee.findUniqueOrThrow({ where: { email: e } });
    expect(row).toMatchObject({ employmentStatus: 'ACTIVE', employmentType: 'PERMANENT', locationId: 'Dubai' });

    const first = signIn(e, res.body.generatedPassword);
    await first.res.expect(204);
    const me = (await first.agent.get('/api/auth/me').expect(200)).body;
    expect(me).toMatchObject({ employeeCode: res.body.employeeCode, role: 'HR' });

    const audit = await prisma.auditLog.findMany({ where: { entityId: row.id }, orderBy: { id: 'asc' } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['employee.created', 'auth.password_set']));
    const created = audit.find((a) => a.action === 'employee.created');
    expect(created?.after).toMatchObject({ status: 'ACTIVE', role: 'HR', source: 'accounts' });
    const stored = JSON.stringify(audit.map((a) => ({ ...a, id: String(a.id) })));
    expect(stored).not.toContain(res.body.generatedPassword);
    expect(stored).not.toMatch(/scrypt/);

    const list = (await as.superAdmin.get('/api/accounts').expect(200)).body as { employeeCode: string }[];
    expect(list.map((a) => a.employeeCode)).toContain(res.body.employeeCode);
  });

  it('takes a given password and the optional details', async () => {
    const e = email('acc-own');
    const password = `Own password ${tag} here`;
    const res = await create(
      'superAdmin',
      body({ email: e, password, employmentType: 'CONTRACT', dateOfJoining: '2026-12-01', departmentId: '' }),
    ).expect(201);
    expect(res.body.generatedPassword).toBeNull();
    const row = await prisma.employee.findUniqueOrThrow({ where: { email: e } });
    expect(row).toMatchObject({ employmentType: 'CONTRACT', departmentId: null });
    expect(row.dateOfJoining.toISOString().slice(0, 10)).toBe('2026-12-01');
    await signIn(e, password).res.expect(204);

    const again = await create('superAdmin', body({ email: e.toUpperCase() })).expect(409);
    expect(again.body.code).toBe('employee.email_taken');
  });

  it('refuses bad details and writes nothing', async () => {
    const before = emails.length;
    const bad = async (over: object, field: string) => {
      const res = await create('superAdmin', body(over)).expect(400);
      expect(res.body.code).toBe('request.invalid');
      expect(res.body.details.problems.map((p: { field: string }) => p.field)).toContain(field);
    };
    await bad({ email: `gs-9${tag}@hrms.local` }, 'email');
    await bad({ email: email('acc-role'), roleId: randomUUID() }, 'roleId');
    await bad({ email: email('acc-org'), companyId: randomUUID() }, 'companyId');
    await bad({ email: email('acc-loc'), locationId: 'Nowhere' }, 'locationId');
    await bad({ email: email('acc-mgr'), reportingManagerId: randomUUID() }, 'reportingManagerId');

    const weak = await create('superAdmin', body({ email: email('acc-weak'), password: 'short' })).expect(400);
    expect(weak.body.code).toBe('account.weak_password');
    await create('superAdmin', { fullName: 'No email', roleId: roleId.Employee }).expect(400);
    // The code, status and sign-in link are never the caller's to choose (mass assignment).
    for (const extra of [
      { employeeCode: 'GS-001' },
      { employmentStatus: 'INACTIVE' },
      { entraObjectId: randomUUID() },
    ]) {
      await create('superAdmin', body({ email: email('acc-extra'), ...extra })).expect(400);
    }

    expect(await prisma.employee.count({ where: { email: { in: emails.slice(before) } } })).toBe(0);
  });

  it('only a Super Admin makes a Super Admin or HR account; an Employee makes none (BR-AUTH-004)', async () => {
    for (const role of ['HR', 'Super Admin']) {
      const res = await create('hr', body({ email: email('acc-priv'), roleId: roleId[role] })).expect(403);
      expect(res.body.code).toBe('account.privileged_role');
    }
    await create('hr', body({ email: email('acc-by-hr') })).expect(201);
    await create('employee', body({ email: email('acc-by-employee') })).expect(403);
  });
});
