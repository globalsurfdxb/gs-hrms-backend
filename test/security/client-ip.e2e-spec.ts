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

/* The visitor's IP behind the frontend's proxy (core/http/client-ip.ts): X-Real-IP only with the proxy secret,
   otherwise TRUST_PROXY_HOPS — a made-up X-Forwarded-For never wins over the proxy's word. Seen through the audit row
   of a failed sign-in. */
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

  it('takes X-Real-IP from a request with the proxy secret, whatever X-Forwarded-For says', async () => {
    const ip = await auditedIp({
      'X-HRMS-Proxy-Secret': SECRET,
      'X-Real-IP': '203.0.113.7',
      'X-Forwarded-For': '1.2.3.4, 198.51.100.1',
    });
    expect(ip).toBe('203.0.113.7');
  });

  it('falls back to TRUST_PROXY_HOPS without the secret or with a wrong one', async () => {
    expect(await auditedIp({ 'X-Real-IP': '203.0.113.8', 'X-Forwarded-For': '198.51.100.9' })).toBe('198.51.100.9');
    expect(
      await auditedIp({
        'X-HRMS-Proxy-Secret': `${SECRET}-wrong`,
        'X-Real-IP': '203.0.113.8',
        'X-Forwarded-For': '198.51.100.10',
      }),
    ).toBe('198.51.100.10');
  });

  it('falls back when X-Real-IP is not an address', async () => {
    const ip = await auditedIp({
      'X-HRMS-Proxy-Secret': SECRET,
      'X-Real-IP': 'not-an-ip',
      'X-Forwarded-For': '198.51.100.11',
    });
    expect(ip).toBe('198.51.100.11');
  });
});
