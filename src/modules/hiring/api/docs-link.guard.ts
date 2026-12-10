import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { DocumentsLinkService } from '../application/documents-link.service.js';

/* Security check M1 (2026-12-10): resolves the candidate's documents link before an upload's multipart body is read.
   Guards run before interceptors, so with an unknown, replaced or closed link the request ends with the same 404
   docs_link.invalid and FileInterceptor never buffers the (up to 10 MB) file. The service checks the link again for
   the upload itself. */
@Injectable()
export class DocsLinkGuard implements CanActivate {
  constructor(private readonly link: DocumentsLinkService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    await this.link.assertLinkOpen(req.headers['x-docs-token']);
    return true;
  }
}
