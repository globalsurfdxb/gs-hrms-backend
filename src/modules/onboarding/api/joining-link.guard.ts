import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { JoiningFormService } from '../application/joining-form.service.js';

/* BR-ONB-025 (as hiring's DocsLinkGuard, security check M1 of 2026-12-10): resolves the joiner's link before an
   upload's multipart body is read. Guards run before interceptors, so with an unknown, replaced, stopped or closed link
   the request ends with the same 404 joining_form.invalid — or 409 joining_form.submitted once sent — and
   FileInterceptor never buffers the (up to 10 MB) file. The service checks the link again for the upload itself. */
@Injectable()
export class JoiningLinkGuard implements CanActivate {
  constructor(private readonly forms: JoiningFormService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    await this.forms.assertLinkEditable(req.headers['x-joining-token']);
    return true;
  }
}
