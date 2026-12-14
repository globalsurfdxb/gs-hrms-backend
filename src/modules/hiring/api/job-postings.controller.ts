import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { JobPostingsService } from '../application/job-postings.service.js';
import { CreateJobPostingDto, RemoveJobPostingDto, UpdateJobPostingDto } from './dto/job-posting.dto.js';
import { JobPostingListResponse, JobPostingResponse, TakeDownListResponse } from './dto/job-posting.response.js';

const FEATURE = PERMISSIONS.hiring.jobs;
const SCOPE =
  'With full hiring access every job; otherwise only the caller’s own jobs — hiring manager or recruiter ' +
  '(BR-HIR-022); another job is 404.';
const WRITE =
  'Needs Jobs → Edit and full hiring access (403 hiring.full_access_required), as changing a job’s details ' +
  '(BR-HIR-048, D12). A record only — nothing is sent to the board. Writes a job History entry and an audit row.';

@ApiTags('Hiring · Job postings')
@ApiCookieAuth()
@Controller('hiring')
export class JobPostingsController {
  constructor(private readonly postings: JobPostingsService) {}

  @RequirePermission(FEATURE)
  @Get('jobs/:jobId/postings')
  @ApiOperation({
    summary: 'Where a job is posted',
    description:
      `Needs Jobs → View. ${SCOPE} BR-HIR-070: the board postings HR recorded, newest first. takeDown = LIVE while ` +
      'the job is not OPEN (D11); repost = the job is open again and this one was taken down.',
  })
  @ApiOkResponse({ type: JobPostingListResponse })
  @ApiErrors(401, 403, 404)
  list(@Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser() user: AuthUser) {
    return this.postings.list(jobId, user);
  }

  @RequirePermission(FEATURE)
  @Get('job-postings/take-down')
  @ApiOperation({
    summary: 'Postings to take down',
    description:
      `Needs Jobs → View. ${SCOPE} D11: every LIVE posting on a job that is on hold, filled, closed or a draft — ` +
      'for the hiring dashboard. Oldest first, at most 500.',
  })
  @ApiOkResponse({ type: TakeDownListResponse })
  @ApiErrors(401, 403)
  takeDown(@CurrentUser() user: AuthUser) {
    return this.postings.takeDown(user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('jobs/:jobId/postings')
  @ApiOperation({
    summary: 'Record a posting',
    description:
      `${WRITE} ${SCOPE} BR-HIR-070: an OPEN job only (409 job_posting.job_not_open); OTHER needs a board name ` +
      '(400 job_posting.board_name); posted today or earlier in the job’s location (400 job_posting.posted_in_future).',
  })
  @ApiCreatedResponse({ type: JobPostingResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  create(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() dto: CreateJobPostingDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.postings.create(jobId, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Patch('jobs/:jobId/postings/:id')
  @ApiOperation({
    summary: 'Correct a posting',
    description:
      `${WRITE} ${SCOPE} While LIVE only (409 job_posting.removed): the board name (OTHER), the link or the posting ` +
      'date; the board itself stays. updatedAt as read (409 job_posting.changed). Never deleted — a wrong record is ' +
      'removed as MISTAKE.',
  })
  @ApiOkResponse({ type: JobPostingResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  update(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateJobPostingDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.postings.update(jobId, id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('jobs/:jobId/postings/:id/remove')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Mark a posting removed',
    description:
      `${WRITE} ${SCOPE} TAKEN_DOWN from the board, or MISTAKE. On or after the posting date, not in the future ` +
      '(400 job_posting.removed_on); default today. Final (409 job_posting.removed) — a repost is a new record. ' +
      'updatedAt as read (409 job_posting.changed).',
  })
  @ApiOkResponse({ type: JobPostingResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  remove(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RemoveJobPostingDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.postings.remove(jobId, id, dto, user);
  }
}
