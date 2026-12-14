import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { Public } from '../../../core/iam/access.decorators.js';
import { CareersService } from '../application/careers.service.js';
import { CareersListQuery } from './dto/careers.query.js';
import { CareersJobResponse, CareersListResponse } from './dto/careers.response.js';

/* The public careers page (Q29 B1, BR-HIR-067; JOB_DISTRIBUTION_PLAN.md D1–D4, tech lead 2026-12-14). Public on
   purpose: job seekers have no account, and job boards link here. Read-only and only the public job fields (no budget,
   no names, no candidates); jobs HR did not list, and drafts, jobs on hold, closed or filled, answer exactly like an
   unknown code. Rate-limited per IP; cacheable for a minute (nothing personal in it). */

const LIMIT = { default: { limit: 60, ttl: 60_000 } };
const WHO = 'Public — no sign-in.';

@ApiTags('Hiring · Careers page (public)')
@Controller('public/careers')
export class CareersController {
  constructor(private readonly careers: CareersService) {}

  // Public: the careers page is for job seekers, who have no account (D1); public job fields only.
  @Public()
  @Throttle(LIMIT)
  @Header('Cache-Control', 'public, max-age=60')
  @Get()
  @ApiOperation({
    summary: 'Open jobs on the careers page',
    description:
      `${WHO} BR-HIR-067: every job that is OPEN, listed by HR and not past its closing date (the last day to apply, ` +
      'in the job’s location), newest first, at most 200. Optionally one location. Only public fields: title, company, ' +
      'department, location, employment type, experience, closing date. 60 requests a minute per IP.',
  })
  @ApiOkResponse({ type: CareersListResponse })
  @ApiErrors(400, 429)
  list(@Query() q: CareersListQuery) {
    return this.careers.list(q.locationId);
  }

  // Public: as above.
  @Public()
  @Throttle(LIMIT)
  @Header('Cache-Control', 'public, max-age=60')
  @Get(':code')
  @ApiParam({ name: 'code', example: 'JOB-0012' })
  @ApiOperation({
    summary: 'One job on the careers page',
    description:
      `${WHO} BR-HIR-067: the job’s public details, adding the description, key skills and qualifications. A job ` +
      'that is not shown (unlisted, not open, past its closing date) is the same 404 careers.job_not_found as an ' +
      'unknown code.',
  })
  @ApiOkResponse({ type: CareersJobResponse })
  @ApiErrors(404, 429)
  job(@Param('code') code: string) {
    return this.careers.job(code);
  }
}
