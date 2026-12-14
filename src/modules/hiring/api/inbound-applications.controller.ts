import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser, HrmsRequest } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { InboundApplicationsService } from '../application/inbound-applications.service.js';
import { ListInboundApplicationsQuery } from './dto/inbound-application.dto.js';
import { InboundApplicationListResponse, InboundApplicationResponse } from './dto/inbound-application.response.js';
import { sendFile } from './send-file.js';

/* HR's inbox of applications from the careers page (job distribution B2b, BR-HIR-069; JOB_DISTRIBUTION_PLAN.md D5,
   D12). No new permission: Candidates → View to see, Candidates → Add to accept or discard. */

const FEATURE = PERMISSIONS.hiring.candidates;
const SCOPE =
  'With full hiring access (Super Admin, HR, Talent Acquisition Manager) every job’s applications; otherwise only ' +
  'those to the caller’s own jobs (hiring manager or recruiter, BR-HIR-022); another is 404.';
const TEXT = 'Everything in it was typed by someone without an account: show it as plain text.';

@ApiTags('Hiring · Careers inbox')
@ApiCookieAuth()
@Controller('hiring/inbound-applications')
export class InboundApplicationsController {
  constructor(private readonly inbound: InboundApplicationsService) {}

  @RequirePermission(FEATURE)
  @Get()
  @ApiOperation({
    summary: 'The careers inbox',
    description:
      `Needs Candidates → View. ${SCOPE} Applications sent on the careers page (BR-HIR-068), newest first; NEW by ` +
      'default. Each shows the CV’s malware scan (PENDING: no download yet; INFECTED: deleted — discard it) and, ' +
      'for NEW ones, a candidate on file with the same email or phone (D5; name only when you may see them; ' +
      `alreadyOnJob when they applied to this job). ${TEXT}`,
  })
  @ApiOkResponse({ type: InboundApplicationListResponse })
  @ApiErrors(400, 401, 403)
  list(@Query() q: ListInboundApplicationsQuery, @CurrentUser() user: AuthUser) {
    return this.inbound.list(q, user);
  }

  @RequirePermission(FEATURE)
  @Get(':id')
  @ApiOperation({
    summary: 'One application from the careers page',
    description: `Needs Candidates → View. ${SCOPE} ${TEXT}`,
  })
  @ApiOkResponse({ type: InboundApplicationResponse })
  @ApiErrors(400, 401, 403, 404)
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.inbound.get(id, user);
  }

  @RequirePermission(FEATURE)
  @Get(':id/cv')
  @ApiOperation({
    summary: 'Download the CV of an application',
    description:
      `Needs Candidates → View. ${SCOPE} Only once the malware scan passed it (409 file.scan_pending while it is ` +
      'checked, 409 file.infected after it was deleted). Streamed as an attachment, audited (file.downloaded).',
  })
  @ApiProduces('application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  @ApiOkResponse({ description: 'File bytes', schema: { type: 'string', format: 'binary' } })
  @ApiErrors(400, 401, 403, 404, 409, 502, 503)
  async cv(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
    @Res() res: Response,
  ): Promise<void> {
    const { file, bytes } = await this.inbound.cv(id, user, req.ip);
    sendFile(res, file, bytes);
  }

  @RequirePermission(FEATURE, 'add')
  @Post(':id/accept')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Accept an application: the candidate on the job',
    description:
      `Needs Candidates → Add. ${SCOPE} BR-HIR-069: only a NEW one (409 inbound.decided) whose CV passed the malware ` +
      'scan (409 inbound.cv_pending / inbound.cv_infected), on an OPEN job (409 application.job_not_open). Adds a new ' +
      'candidate at Applied with the source, consent time, a copy of the CV and the message as the first note — or, ' +
      'when a candidate on file has the same email or phone (D5), adds that candidate to the job without changing ' +
      'their details (409 application.already_applied when already on it; 409 candidate.duplicate when it is a ' +
      'candidate you may not see — HR accepts it). Returns the application with candidateId and applicationId.',
  })
  @ApiOkResponse({ type: InboundApplicationResponse })
  @ApiErrors(400, 401, 403, 404, 409, 502, 503)
  accept(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: HrmsRequest) {
    return this.inbound.accept(id, user, req.ip);
  }

  @RequirePermission(FEATURE, 'add')
  @Post(':id/discard')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Discard an application',
    description:
      `Needs Candidates → Add. ${SCOPE} BR-HIR-069: only a NEW one (409 inbound.decided). It is not taken forward and ` +
      'is deleted later with its CV (D9).',
  })
  @ApiOkResponse({ type: InboundApplicationResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  discard(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.inbound.discard(id, user);
  }
}
