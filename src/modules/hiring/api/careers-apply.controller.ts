import {
  Body,
  Controller,
  HttpCode,
  Ip,
  Param,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiAcceptedResponse,
  ApiBody,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { MultipartUpload } from '../../../core/files/application/module-files.service.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { Public } from '../../../core/iam/access.decorators.js';
import { CareersApplyService } from '../application/careers-apply.service.js';
import { CAREERS_CONSENT_VERSION, CAREERS_CV_MAX_BYTES } from '../domain/careers-apply.js';
import { CareersApplyGuard } from './careers-apply.guard.js';
import { ApplyDto, ApplyQuery } from './dto/careers-apply.dto.js';

/* Applying on the public careers page (job distribution B2a, BR-HIR-068; JOB_DISTRIBUTION_PLAN.md D5–D7). Public on
   purpose: job seekers have no account (D1, decided 2026-12-14). What stops abuse: the Cloudflare Turnstile bot check
   and the job checked before the body is read (CareersApplyGuard), 5 requests a minute per IP here plus 30
   applications an hour per IP and 3 a day per email (dropped silently), the HRMS origin on the write (OriginGuard),
   CVs PDF/DOCX ≤5 MB by content and held until the malware scan passes, and the same answer whatever happens next.
   Nothing becomes a candidate until HR accepts it from the inbox (B2b). */

const LIMIT = { default: { limit: 5, ttl: 60_000 } };

class ApplyReceivedResponse {
  @ApiProperty({ example: true }) received: true;
}

@ApiTags('Hiring · Careers page (public)')
@Controller('public/careers')
export class CareersApplyController {
  constructor(private readonly apply: CareersApplyService) {}

  // Public: job seekers have no account (D1); Turnstile, rate limits and the malware scan guard it (see above).
  @Public()
  @Throttle(LIMIT)
  @Post(':code/apply')
  @HttpCode(202)
  @UseGuards(CareersApplyGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: CAREERS_CV_MAX_BYTES,
        files: 1,
        fields: 12,
        fieldNameSize: 40,
        fieldSize: 2000,
        parts: 13,
      },
    }),
  )
  @ApiParam({ name: 'code', example: 'JOB-0012' })
  @ApiHeader({
    name: 'X-Turnstile-Token',
    required: true,
    description: 'The token from the Cloudflare Turnstile widget on the form (one use)',
  })
  @ApiOperation({
    summary: 'Apply for a job on the careers page',
    description:
      'Public — no sign-in. Only when the job page says applyOpen (else 503 careers.apply_closed) and the job is ' +
      'shown (else 404 careers.job_not_found). The Turnstile token in X-Turnstile-Token is checked first (400 ' +
      'careers.bot_check_failed; 503 bot_check.unavailable). Multipart form: the fields below and `file`, the CV — PDF ' +
      'or DOCX up to 5 MB, checked by content (400 file.type_not_allowed, 413 file.too_large). Consent to the current ' +
      `privacy notice (consentVersion ${CAREERS_CONSENT_VERSION}; 400 careers.consent_required / ` +
      'careers.consent_outdated). ?src= records the job board. Always 202 { received: true } once the form is valid — ' +
      'also when a limit drops it (3 a day per email, 30 an hour per IP) — so the answer never says whether someone ' +
      'applied before. The CV is malware-scanned before HR can open it — or, while no scanner runs and ' +
      'CAREERS_ALLOW_UNSCANNED_CVS allows it (until the move to Azure (decided 2026-12-15)), stored NOT_SCANNED; the application waits in HR’s inbox. 5 ' +
      'requests a minute per IP.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name', 'email', 'phone', 'experienceYears', 'noticeDays', 'consent', 'consentVersion', 'file'],
      properties: {
        name: { type: 'string', example: 'Priya Nair' },
        email: { type: 'string', example: 'priya.nair@example.com' },
        phone: { type: 'string', example: '+971 50 123 4567' },
        currentCity: { type: 'string', example: 'Dubai' },
        experienceYears: { type: 'number', example: 4.5 },
        noticeDays: { type: 'integer', example: 30 },
        message: { type: 'string', example: 'I have five years of SD-WAN work.' },
        consent: { type: 'string', enum: ['true'] },
        consentVersion: { type: 'string', example: CAREERS_CONSENT_VERSION },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiAcceptedResponse({ type: ApplyReceivedResponse })
  @ApiErrors(400, 403, 404, 413, 429, 502, 503)
  submit(
    @Param('code') code: string,
    @Query() q: ApplyQuery,
    @Body() dto: ApplyDto,
    @UploadedFile() file: MultipartUpload | undefined,
    @Ip() ip: string,
  ) {
    return this.apply.apply(code, dto, file, q.src, ip);
  }
}
