import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { AppError } from '../../shared/errors/app-error.js';

/* Cloudflare Turnstile, the bot check on public forms (job distribution D7, docs/security.md §5). The browser widget
   gives a one-time token; the server sends it with the secret to Cloudflare's siteverify and gets success or not.
   Only the token, the secret and the caller's IP are sent — nothing from the form. Without TURNSTILE_SECRET_KEY the
   check is not available and the forms that need it stay closed. Locally and in tests use Cloudflare's test keys
   (docs/security.md) or point TURNSTILE_VERIFY_URL at a stand-in. */

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 10_000;
/** Turnstile tokens are at most 2048 characters. */
const MAX_TOKEN = 2048;

@Injectable()
export class TurnstileService {
  private readonly log = new Logger(TurnstileService.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  /** True when a secret is configured. */
  get available(): boolean {
    return !!this.config.get('TURNSTILE_SECRET_KEY', { infer: true });
  }

  /** True when Cloudflare accepts the token. A missing or malformed token is false without asking. 503
      bot_check.unavailable when Cloudflare cannot be reached or the check is not configured. */
  async verify(token: string | undefined, ip: string | undefined): Promise<boolean> {
    const secret = this.config.get('TURNSTILE_SECRET_KEY', { infer: true });
    if (!secret) throw unavailable();
    if (!token || token.length > MAX_TOKEN) return false;
    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.set('remoteip', ip);
    let res: Response;
    try {
      res = await fetch(this.config.get('TURNSTILE_VERIFY_URL', { infer: true }) ?? SITEVERIFY, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      this.log.error({ error: (err as Error)?.name ?? 'Error' }, 'Turnstile could not be reached');
      throw unavailable();
    }
    if (!res.ok) {
      this.log.error({ status: res.status }, 'Turnstile answered with an error');
      throw unavailable();
    }
    const result = (await res.json().catch(() => null)) as { success?: unknown } | null;
    return result?.success === true;
  }
}

const unavailable = () => new AppError('bot_check.unavailable', 'The bot check is not available. Try again later', 503);
