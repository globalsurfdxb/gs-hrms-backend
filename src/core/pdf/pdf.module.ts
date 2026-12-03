import { Global, Module } from '@nestjs/common';
import { PdfService } from './pdf.service.js';

/** HTML → PDF (Gotenberg). Global, like audit: modules inject `PdfService` without importing this module. */
@Global()
@Module({ providers: [PdfService], exports: [PdfService] })
export class PdfModule {}
