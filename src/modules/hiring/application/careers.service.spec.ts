import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.js';
import type { ModuleFilesService } from '../../../core/files/application/module-files.service.js';
import type { TurnstileService } from '../../../core/turnstile/turnstile.service.js';
import type { CareersRepository } from '../infrastructure/careers.repository.js';
import { CareersService } from './careers.service.js';

const service = (o: { scanner: boolean; turnstile: boolean; allowUnscanned: boolean }) =>
  new CareersService(
    {} as CareersRepository,
    { scanAvailable: o.scanner } as ModuleFilesService,
    { available: o.turnstile } as TurnstileService,
    { get: () => o.allowUnscanned } as unknown as ConfigService<Env, true>,
  );

describe('BR-HIR-068 the careers apply form is open', () => {
  it('with the bot check and a malware scanner; CVs are scanned', () => {
    const s = service({ scanner: true, turnstile: true, allowUnscanned: false });
    expect(s.applyOpen).toBe(true);
    expect(s.scansCvs).toBe(true);
  });

  it('never without the bot check', () => {
    expect(service({ scanner: true, turnstile: false, allowUnscanned: true }).applyOpen).toBe(false);
  });

  it('without a scanner only while CAREERS_ALLOW_UNSCANNED_CVS accepts unscanned CVs (until the move to Azure)', () => {
    expect(service({ scanner: false, turnstile: true, allowUnscanned: false }).applyOpen).toBe(false);
    const s = service({ scanner: false, turnstile: true, allowUnscanned: true });
    expect(s.applyOpen).toBe(true);
    expect(s.scansCvs).toBe(false);
  });

  it('scans CVs whenever a scanner runs, also with the allowance left on', () => {
    expect(service({ scanner: true, turnstile: true, allowUnscanned: true }).scansCvs).toBe(true);
  });
});
