import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { CandidateFeedbackRequestsService } from '../application/candidate-feedback-requests.service.js';
import { ListFeedbackRequestsQuery } from './dto/candidate-feedback-request.dto.js';
import {
  CandidateFeedbackRequestDetailResponse,
  CandidateFeedbackRequestListResponse,
} from './dto/candidate-feedback-request.response.js';

/** BR-HIR-022, shared by every route. */
const SCOPE =
  'With full hiring access (Jobs → View and Requisitions → View: Super Admin, HR, Talent Acquisition Manager) any ' +
  'request; otherwise only those on the caller’s own jobs (hiring manager or recruiter) — anything else is 404.';
const ANSWERS =
  'The answers and remarks are included only for full hiring access (BR-HIR-063); everyone else sees the status.';
const WHAT =
  'Candidate feedback is the candidate’s review of their interview experience — not the interviewer’s scorecard of ' +
  'the candidate.';

/* Candidate feedback requests (INTERVIEW_FEEDBACK_PLAN.md B3; BR-HIR-060…063). One per completed interview whose job
   asks for feedback; made by POST /hiring/interviews/:id/complete. */
@ApiTags('Hiring · Candidate feedback requests')
@ApiCookieAuth()
@Controller('hiring/candidate-feedback/requests')
export class CandidateFeedbackRequestsController {
  constructor(private readonly requests: CandidateFeedbackRequestsService) {}

  @RequirePermission(PERMISSIONS.hiring.candidates)
  @Get()
  @ApiOperation({
    summary: 'List candidate feedback requests',
    description:
      `${WHAT} Needs Candidates → View. ${SCOPE} Filter by candidate, application, interview or job (the newest 200, ` +
      `latest interview first). ${ANSWERS} An OPEN request past its link’s last day shows as state EXPIRED.`,
  })
  @ApiOkResponse({ type: CandidateFeedbackRequestListResponse })
  @ApiErrors(400, 401, 403)
  list(@Query() query: ListFeedbackRequestsQuery, @CurrentUser() user: AuthUser) {
    return this.requests.list(query, user);
  }

  @RequirePermission(PERMISSIONS.hiring.candidates)
  @Get(':id')
  @ApiOperation({
    summary: 'Get one candidate feedback request',
    description: `${WHAT} Needs Candidates → View. ${SCOPE} With the questions of the version asked. ${ANSWERS}`,
  })
  @ApiOkResponse({ type: CandidateFeedbackRequestDetailResponse })
  @ApiErrors(400, 401, 403, 404)
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.requests.get(id, user);
  }

  @RequirePermission(PERMISSIONS.hiring.interviews, 'edit')
  @Post(':id/resend')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send a new feedback link',
    description:
      `Needs Interviews → Edit. ${SCOPE} Only an OPEN request (409 candidate_feedback.not_open), until 30 days after ` +
      'the interview (409 candidate_feedback.resend_window). The old link stops working; the new one works for 14 ' +
      'days and is in `linkUrl`, shown once.',
  })
  @ApiOkResponse({ type: CandidateFeedbackRequestDetailResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  resend(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.requests.resend(id, user);
  }

  @RequirePermission(PERMISSIONS.hiring.interviews, 'edit')
  @Post(':id/skip')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Stop asking for feedback',
    description:
      `Needs Interviews → Edit. ${SCOPE} Only an OPEN request (409 candidate_feedback.not_open). The request becomes ` +
      'SKIPPED and its link stops working.',
  })
  @ApiOkResponse({ type: CandidateFeedbackRequestDetailResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  skip(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.requests.skip(id, user);
  }
}
