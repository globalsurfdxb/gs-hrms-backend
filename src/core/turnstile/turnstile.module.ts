import { Global, Module } from '@nestjs/common';
import { TurnstileService } from './turnstile.service.js';

/** The bot check on public forms (Cloudflare Turnstile). Global: modules inject `TurnstileService`. */
@Global()
@Module({ providers: [TurnstileService], exports: [TurnstileService] })
export class TurnstileModule {}
