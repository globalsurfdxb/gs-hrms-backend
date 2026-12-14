import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { CareersApplyService } from '../application/careers-apply.service.js';

/* Applying on the careers page (BR-HIR-068): checked before the multipart body is read, as the documents link (M1) —
   guards run before interceptors, so a closed form, a job not shown or a failed bot check never buffers a CV. The
   Turnstile token travels in the X-Turnstile-Token header for that reason. */
@Injectable()
export class CareersApplyGuard implements CanActivate {
  constructor(private readonly apply: CareersApplyService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const token = req.headers['x-turnstile-token'];
    await this.apply.assertCanApply(
      String(req.params['code'] ?? ''),
      typeof token === 'string' ? token : undefined,
      req.ip,
    );
    return true;
  }
}
