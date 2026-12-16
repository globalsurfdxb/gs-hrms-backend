import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { createTestApp, ORIGIN } from '../app.js';

const SECRET = 'proxy-secret-for-the-e2e-tests-0123456789';

// Before the app module is imported (settings with a default are read then): one proxy hop trusted, as a fallback.
vi.hoisted(() => {
  process.env['TRUST_PROXY_HOPS'] = '1';
  process.env['FRONTEND_PROXY_SECRET'] = 'proxy-secret-for-the-e2e-tests-0123456789';
});

/* The visitor's IP behind the frontend's proxy (core/http/client-ip.ts): X-HRMS-Client-IP only with the proxy
   secret, otherwise TRUST_PROXY_HOPS — a made-up X-Forwarded-For or X-Real-IP never wins over the proxy's word. Seen
   through the audit row of a failed sign-in. */
describe('Visitor IP from the frontend proxy', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let n = 0;

  /** A failed sign-in with these headers; returns the IP its audit row recorded. */
  async function auditedIp(headers: Record<string, string>): Promise<string | null> {
    const email = `ip-check-${Date.now()}-${n++}@hrms.local`;
    let req = request(app.getHttpServer()).post('/api/auth/dev/password-login').set('Origin', ORIGIN);
    for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
    await req.send({ email, password: 'wrong-password' }).expect(401);
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.sign_in_failed', actorLabel: email } });
    return row.ip;
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  afterAll(async () => {
    delete process.env['TRUST_PROXY_HOPS'];
    delete process.env['FRONTEND_PROXY_SECRET'];
    await app.close();
  });

  it('takes X-HRMS-Client-IP with the proxy secret, whatever X-Forwarded-For and X-Real-IP say', async () => {
    const ip = await auditedIp({
      'X-HRMS-Proxy-Secret': SECRET,
      'X-HRMS-Client-IP': '203.0.113.7',
      'X-Real-IP': '198.51.100.2',
      'X-Forwarded-For': '1.2.3.4, 198.51.100.1',
    });
    expect(ip).toBe('203.0.113.7');
  });

  it('falls back to TRUST_PROXY_HOPS without the secret or with a wrong one', async () => {
    expect(await auditedIp({ 'X-HRMS-Client-IP': '203.0.113.8', 'X-Forwarded-For': '198.51.100.9' })).toBe(
      '198.51.100.9',
    );
    expect(
      await auditedIp({
        'X-HRMS-Proxy-Secret': `${SECRET}-wrong`,
        'X-HRMS-Client-IP': '203.0.113.8',
        'X-Forwarded-For': '198.51.100.10',
      }),
    ).toBe('198.51.100.10');
  });

  it('falls back when X-HRMS-Client-IP is not an address', async () => {
    const ip = await auditedIp({
      'X-HRMS-Proxy-Secret': SECRET,
      'X-HRMS-Client-IP': 'not-an-ip',
      'X-Forwarded-For': '198.51.100.11',
    });
    expect(ip).toBe('198.51.100.11');
  });
});
