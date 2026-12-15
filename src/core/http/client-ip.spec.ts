import type { NextFunction, Request, Response } from 'express';
import { PROXY_SECRET_HEADER, proxySecretMatches, realIpOf, trustedClientIp } from './client-ip.js';

const SECRET = 's'.repeat(40);

/** A request whose prototype has the trust-proxy answer, like Express's. */
function fakeReq(headers: Record<string, string>): Request {
  const proto = {
    get ip() {
      return '10.0.0.1';
    },
  };
  return Object.assign(Object.create(proto) as Request, { headers: { ...headers } });
}
const run = (req: Request, secret: string | undefined = SECRET) => {
  const next = vi.fn() as NextFunction;
  trustedClientIp(secret)(req, {} as Response, next);
  expect(next).toHaveBeenCalledOnce();
  return req;
};

describe('the visitor IP from the frontend proxy (client-ip)', () => {
  it('takes X-Real-IP when the request carries the proxy secret', () => {
    const req = run(fakeReq({ [PROXY_SECRET_HEADER]: SECRET, 'x-real-ip': ' 203.0.113.7 ' }));
    expect(req.ip).toBe('203.0.113.7');
  });

  it('keeps the trust-proxy answer without the secret, with a wrong one, or when none is configured', () => {
    expect(run(fakeReq({ 'x-real-ip': '203.0.113.7' })).ip).toBe('10.0.0.1');
    expect(run(fakeReq({ [PROXY_SECRET_HEADER]: `${SECRET}x`, 'x-real-ip': '203.0.113.7' })).ip).toBe('10.0.0.1');
    const unconfigured = fakeReq({ [PROXY_SECRET_HEADER]: SECRET, 'x-real-ip': '203.0.113.7' });
    trustedClientIp(undefined)(unconfigured, {} as Response, vi.fn() as NextFunction);
    expect(unconfigured.ip).toBe('10.0.0.1');
  });

  it('ignores an X-Real-IP that is not one address', () => {
    for (const bad of ['not-an-ip', '203.0.113.7, 1.2.3.4', ''])
      expect(run(fakeReq({ [PROXY_SECRET_HEADER]: SECRET, 'x-real-ip': bad })).ip).toBe('10.0.0.1');
    expect(realIpOf('2001:db8::1')).toBe('2001:db8::1');
  });

  it('removes the secret header before anything else sees it', () => {
    expect(run(fakeReq({ [PROXY_SECRET_HEADER]: 'wrong' })).headers[PROXY_SECRET_HEADER]).toBeUndefined();
    expect(run(fakeReq({ [PROXY_SECRET_HEADER]: SECRET })).headers[PROXY_SECRET_HEADER]).toBeUndefined();
  });

  it('never matches an empty or missing secret', () => {
    expect(proxySecretMatches('', '')).toBe(false);
    expect(proxySecretMatches(undefined, SECRET)).toBe(false);
    expect(proxySecretMatches(['a'], SECRET)).toBe(false);
  });
});
