import { Controller, Get, Param, ParseUUIDPipe, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser, HrmsRequest } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { SignedIn } from '../../../core/iam/access.decorators.js';
import { InterviewsService } from '../application/interviews.service.js';
import { MyInterviewsResponse, MyReferralsResponse, PanelCandidateResponse } from './dto/interview.response.js';
import { sendFile } from './send-file.js';

/* Self-service hiring pages (My Space): any signed-in employee, always about themselves (@CurrentUser). */
@ApiTags('Hiring · My Space')
@ApiCookieAuth()
@Controller('me')
export class MyHiringController {
  constructor(private readonly hiring: InterviewsService) {}

  @SignedIn()
  @Get('interviews')
  @ApiOperation({
    summary: 'My interviews',
    description:
      'Any signed-in employee. The interviews you are on the panel for, whatever your role: candidate name, job ' +
      'title, round, local time, mode, link, notes and the rest of the panel. No candidate contact details, salary ' +
      'or stage history.',
  })
  @ApiOkResponse({ type: MyInterviewsResponse })
  @ApiErrors(401)
  interviews(@CurrentUser() user: AuthUser) {
    return this.hiring.mine(user);
  }

  @SignedIn()
  @Get('candidates/:id')
  @ApiOperation({
    summary: 'A candidate I interview',
    description:
      'Any signed-in employee on the panel of at least one interview of this candidate (any status), whatever ' +
      'their role (BR-HIR-049). Read-only: name, current role, experience, notice, visa status, the CV (name and file), links, ' +
      'tags, and only the applications and interviews you are on. No email, phone, salary, source, notes or stage ' +
      'history. Any other candidate is 404.',
  })
  @ApiOkResponse({ type: PanelCandidateResponse })
  @ApiErrors(400, 401, 404)
  candidate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.hiring.panelCandidate(id, user);
  }

  @SignedIn()
  @Get('candidates/:id/cv')
  @ApiOperation({
    summary: 'The CV of a candidate I interview',
    description:
      'Any signed-in employee on the panel of at least one interview of this candidate (any status), as the ' +
      'read-only view (BR-HIR-049). BR-HIR-053 (decided 2026-12-10): panelists may download the CV, which can hold ' +
      'contact details the view leaves out; streamed as an attachment and audited (file.downloaded). Any other ' +
      'candidate is 404; 404 candidate_cv.not_found when no CV file is uploaded.',
  })
  @ApiProduces('application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  @ApiOkResponse({ description: 'File bytes', schema: { type: 'string', format: 'binary' } })
  @ApiErrors(400, 401, 404, 502, 503)
  async candidateCv(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
    @Res() res: Response,
  ): Promise<void> {
    const { file, bytes } = await this.hiring.panelCv(id, user, req.ip);
    sendFile(res, file, bytes);
  }

  @SignedIn()
  @Get('referrals')
  @ApiOperation({
    summary: 'My referrals',
    description:
      'Any signed-in employee. Candidates HR recorded with you as the referrer (source Employee Referral), one row ' +
      'per job with the status in plain words only (RECEIVED, IN_PROCESS, OFFER_STAGE, HIRED, NOT_SELECTED, ' +
      'CLOSED), and the open roles that take referrals. Nothing is public: tell HR about the person you refer.',
  })
  @ApiOkResponse({ type: MyReferralsResponse })
  @ApiErrors(401)
  referrals(@CurrentUser() user: AuthUser) {
    return this.hiring.referrals(user);
  }
}
