import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

/* The visitor's IP (req.ip: audit rows, rate limits, the Turnstile check) when the frontend's proxy forwards the API.

   Hosted, the browser calls /api on the Vercel site, which forwards it to the backend: browser → Vercel → Cloudflare →
   Render → app. Counting proxies (TRUST_PROXY_HOPS) cannot find the visitor there, because Vercel passes on an
   X-Forwarded-For the browser sends — a made-up address would be taken as the visitor's (checked 2026-12-15). Vercel
   puts the visitor's address in X-Real-IP, and the frontend's Vercel route adds X-HRMS-Proxy-Secret, which Vercel sets
   on its side so a visitor cannot send it. Only a request carrying FRONTEND_PROXY_SECRET has its X-Real-IP believed;
   anything else (the backend's own URL called directly, health checks) keeps the TRUST_PROXY_HOPS answer. The secret
   header is removed before anything else sees the request, so it is never logged. */

export const PROXY_SECRET_HEADER = 'x-hrms-proxy-secret';

const digest = (s: string) => createHash('sha256').update(s).digest();

/** True when `given` is the configured secret (compared in constant time). */
export function proxySecretMatches(given: unknown, secret: string | undefined): boolean {
  if (!secret || typeof given !== 'string' || !given) return false;
  return timingSafeEqual(digest(given), digest(secret));
}

/** The address in X-Real-IP when it is one IPv4 or IPv6 address; otherwise null. */
export function realIpOf(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const ip = header.trim();
  return isIP(ip) ? ip : null;
}

/** Express middleware, first in the chain (`configureApp`). */
export function trustedClientIp(secret: string | undefined) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const given = req.headers[PROXY_SECRET_HEADER];
    delete req.headers[PROXY_SECRET_HEADER];
    const ip = proxySecretMatches(given, secret) ? realIpOf(req.headers['x-real-ip']) : null;
    // req.ip is a getter on Express's request prototype (it reads trust proxy); an own property takes its place.
    if (ip) Object.defineProperty(req, 'ip', { value: ip, configurable: true, enumerable: true });
    next();
  };
}
