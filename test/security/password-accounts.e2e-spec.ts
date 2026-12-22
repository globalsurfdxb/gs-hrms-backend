import { randomBytes, randomInt } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { createTestApp, ORIGIN, PERSONA, signInAs } from '../app.js';

type Who = keyof typeof PERSONA;
type Agent = ReturnType<typeof request.agent>;

/* People's own sign-in passwords (BR-AUTH-001…004): an admin sets one, the person signs in on the normal form. The test
   makes its own throwaway employees (fictional example.com addresses) and deletes them afterwards. The password form
   is rate-limited to 10 a minute per route, so the lockout test uses the old path and the rest the new one. */
describe('Password accounts', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const as = {} as Record<Who, Agent>;
  const tag = randomBytes(3).toString('hex');
  const made: string[] = [];
  let plain: { id: string; code: string; email: string };
  let hrTester: { id: string; code: string; email: string };

  const login = (email: string, password: string, path = '/api/auth/password-login') => {
    const agent = request.agent(app.getHttpServer());
    return { agent, res: agent.post(path).set('Origin', ORIGIN).send({ email, password }) };
  };
  const setPassword = (who: Who, code: string, body: object = {}) =>
    as[who].post(`/api/accounts/${code}/password`).set('Origin', ORIGIN).send(body);
  const lastFailure = (email: string) =>
    prisma.auditLog.findFirstOrThrow({
      where: { action: 'auth.sign_in_failed', actorLabel: email },
      orderBy: { id: 'desc' },
    });

  async function employee(prefix: string, roleName: string) {
    const company = await prisma.company.findUniqueOrThrow({ where: { shortCode: 'GSIT' } });
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const code = `GS-9${randomInt(100_000, 1_000_000)}`;
    const email = `${prefix}-${tag}@example.com`;
    const e = await prisma.employee.create({
      data: {
        employeeCode: code,
        email,
        fullName: `TEST – delete ${prefix} ${tag}`,
        locationId: 'Dubai',
        companyId: company.id,
        roleId: role.id,
        employmentStatus: 'ACTIVE',
        employmentType: 'PERMANENT',
        dateOfJoining: new Date('2024-01-01'),
      },
    });
    made.push(e.id);
    return { id: e.id, code, email };
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    for (const who of ['superAdmin', 'hr', 'employee'] as const) as[who] = await signInAs(app, PERSONA[who]);
    plain = await employee('pw-plain', 'Employee');
    hrTester = await employee('pw-hr', 'HR');
  });
  afterAll(async () => {
    await prisma.employee.deleteMany({ where: { id: { in: made } } });
    await app.close();
  });

  it('lets a person an admin gave a password sign in on both paths, and lists them', async () => {
    const password = `Long enough ${tag} phrase`;
    const set = await setPassword('superAdmin', plain.code, { password }).expect(200);
    expect(set.body).toMatchObject({ employeeCode: plain.code, email: plain.email, generatedPassword: null });

    const first = login(plain.email.toUpperCase(), password);
    await first.res.expect(204);
    expect((await first.agent.get('/api/auth/me').expect(200)).body).toMatchObject({ employeeCode: plain.code });
    await login(plain.email, password, '/api/auth/dev/password-login').res.expect(204);

    const session = await prisma.session.findFirstOrThrow({
      where: { employeeId: plain.id, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    expect(session.method).toBe('PASSWORD');

    const list = await as.superAdmin.get('/api/accounts').expect(200);
    const row = list.body.find((r: { employeeCode: string }) => r.employeeCode === plain.code);
    expect(row).toMatchObject({ email: plain.email, role: 'Employee', locked: false, lockedUntil: null });
    expect(row.lastSignInAt).not.toBeNull();
    expect(JSON.stringify(list.body)).not.toMatch(/scrypt|passwordHash/);
  });

  it('gives the same 401 for a wrong password, an unknown email and someone without a password', async () => {
    const wrong = await login(plain.email, 'not the right password').res.expect(401);
    const unknown = await login(`nobody-${tag}@example.com`, 'not the right password').res.expect(401);
    const none = await login(hrTester.email, 'not the right password').res.expect(401);
    for (const res of [wrong, unknown, none]) {
      expect(res.body).toMatchObject({ code: 'auth.invalid_credentials', message: 'Email or password is incorrect' });
    }
    expect((await lastFailure(plain.email)).after).toMatchObject({ reason: 'bad_credentials', method: 'PASSWORD' });
    expect((await lastFailure(hrTester.email)).after).toMatchObject({ reason: 'no_password', method: 'PASSWORD' });
  });

  it('locks the account after 5 wrong passwords in a row; a new password unlocks it (BR-AUTH-003)', async () => {
    const password = `Lockout test ${tag} phrase`;
    await setPassword('superAdmin', plain.code, { password }).expect(200);
    const old = '/api/auth/dev/password-login';
    for (let i = 0; i < 5; i++) await login(plain.email, `wrong password ${i}`, old).res.expect(401);
    expect((await lastFailure(plain.email)).after).toMatchObject({ lockedNow: true });

    // Locked: even the right password gets the same answer.
    await login(plain.email, password, old).res.expect(401);
    expect((await lastFailure(plain.email)).after).toMatchObject({ reason: 'locked' });
    const list = await as.superAdmin.get('/api/accounts').expect(200);
    expect(list.body.find((r: { employeeCode: string }) => r.employeeCode === plain.code)).toMatchObject({
      locked: true,
    });

    await setPassword('superAdmin', plain.code, { password }).expect(200);
    await login(plain.email, password, old).res.expect(204);
  });

  it('makes a password when none is given, and a reset ends the old sessions', async () => {
    const before = login(plain.email, `Lockout test ${tag} phrase`);
    await before.res.expect(204);
    await before.agent.get('/api/auth/me').expect(200);

    const reset = await setPassword('superAdmin', plain.code).expect(200);
    expect(reset.body.generatedPassword).toMatch(/^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);
    expect(reset.body.sessionsEnded).toBeGreaterThanOrEqual(1);
    await before.agent.get('/api/auth/me').expect(401);
    await login(plain.email, reset.body.generatedPassword).res.expect(204);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'auth.password_reset', entityId: plain.id },
      orderBy: { id: 'desc' },
    });
    expect(audit).toMatchObject({ module: 'Security', actorLabel: expect.any(String) });
    const stored = JSON.stringify({ ...audit, id: String(audit.id) });
    expect(stored).not.toContain(reset.body.generatedPassword);
    expect(stored).not.toMatch(/scrypt/);
  });

  it('removing the password stops password sign-in', async () => {
    const reset = await setPassword('superAdmin', plain.code).expect(200);
    const res = await as.superAdmin.delete(`/api/accounts/${plain.code}/password`).set('Origin', ORIGIN).expect(200);
    expect(res.body).toMatchObject({ employeeCode: plain.code });
    await login(plain.email, reset.body.generatedPassword).res.expect(401);
    const again = await as.superAdmin.delete(`/api/accounts/${plain.code}/password`).set('Origin', ORIGIN);
    expect(again.status).toBe(404);
    expect(again.body.code).toBe('account.no_password');
  });

  it('refuses a weak password, a demo account and an unknown code', async () => {
    const short = await setPassword('superAdmin', plain.code, { password: 'short' }).expect(400);
    expect(short.body.code).toBe('account.weak_password');
    const email = await setPassword('superAdmin', plain.code, { password: plain.email.toUpperCase() }).expect(400);
    expect(email.body.code).toBe('account.weak_password');
    const demo = await setPassword('superAdmin', PERSONA.employee, { password: `Demo account ${tag}` }).expect(409);
    expect(demo.body.code).toBe('account.demo_account');
    await setPassword('superAdmin', 'GS-0000000', { password: `Nobody here ${tag}` }).expect(404);
    await setPassword('superAdmin', plain.code, { password: 42 }).expect(400);
  });

  it('only a Super Admin manages an HR account; an Employee manages none (BR-AUTH-004)', async () => {
    const privileged = await setPassword('hr', hrTester.code, { password: `Hr tester ${tag} pw` }).expect(403);
    expect(privileged.body.code).toBe('account.privileged_role');
    await setPassword('superAdmin', hrTester.code, { password: `Hr tester ${tag} pw` }).expect(200);

    await as.employee.get('/api/accounts').expect(403);
    await setPassword('employee', plain.code, { password: `Employee try ${tag}` }).expect(403);
    await as.employee.delete(`/api/accounts/${hrTester.code}/password`).set('Origin', ORIGIN).expect(403);
  });

  it('refuses someone who may not sign in', async () => {
    await prisma.employee.update({ where: { id: plain.id }, data: { employmentStatus: 'INACTIVE' } });
    try {
      const res = await setPassword('superAdmin', plain.code, { password: `Inactive ${tag} phrase` }).expect(409);
      expect(res.body.code).toBe('account.not_active');
    } finally {
      await prisma.employee.update({ where: { id: plain.id }, data: { employmentStatus: 'ACTIVE' } });
    }
  });
});
