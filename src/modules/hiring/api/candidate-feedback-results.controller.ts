import { Controller, Get, Header, Param, ParseUUIDPipe, Query, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { AuthUser, HrmsRequest } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { CandidateFeedbackResultsService } from '../application/candidate-feedback-results.service.js';
import { CandidateFeedbackResultsQuery } from './dto/candidate-feedback-results.dto.js';
import { CandidateFeedbackSummaryResponse } from './dto/candidate-feedback-results.response.js';

/** Exports are watched for bulk access: 10 a minute per person. */
const EXPORTS = { default: { limit: 10, ttl: 60_000 } };
const WHAT =
  'Candidate feedback is the candidate’s review of their interview experience — not the interviewer’s scorecard of ' +
  'the candidate.';
const FULL =
  'Needs Hiring reports → View and full hiring access (Jobs → View and Requisitions → View); without full access ' +
  '403 hiring.full_access_required.';
const ANON =
  'Anonymous: no names and never the remarks. Counts are per form version (choices matched by id); while a version ' +
  'has fewer than 3 answers its counts are null (`shown` false). Response rate = answered ÷ (requests − skipped).';

/* Candidate feedback results (INTERVIEW_FEEDBACK_PLAN.md B5; BR-HIR-063/066). Read-only. */
@ApiTags('Hiring · Candidate feedback results')
@ApiCookieAuth()
@Controller('hiring')
export class CandidateFeedbackResultsController {
  constructor(private readonly results: CandidateFeedbackResultsService) {}

  @RequirePermission(PERMISSIONS.hiring.reports)
  @Get('candidate-feedback/summary')
  @ApiOperation({
    summary: 'Candidate feedback results',
    description:
      `${WHAT} ${FULL} Requests, answered, response rate and each question’s choice counts, filtered by job, ` +
      `location, recruiter, form and interview dates (the location’s calendar). ${ANON} BR-HIR-066.`,
  })
  @ApiOkResponse({ type: CandidateFeedbackSummaryResponse })
  @ApiErrors(400, 401, 403)
  summary(@Query() q: CandidateFeedbackResultsQuery, @CurrentUser() user: AuthUser) {
    return this.results.summary(q, user);
  }

  @RequirePermission(PERMISSIONS.hiring.reports)
  @Get('candidate-feedback/export')
  @Throttle(EXPORTS)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('text/csv')
  @ApiOperation({
    summary: 'Export candidate feedback as CSV',
    description:
      `${WHAT} ${FULL} Same filters as the results. One row per answered request: job code, location, form, ` +
      'version, round, interview and submitted dates, then one cell per question ("question: picks"). No name, ' +
      'never the remarks; versions with fewer than 3 answers are left out. Every export is audited (Hiring · ' +
      'candidate_feedback.exported, with the filters and row count). At most 10 a minute (429).',
  })
  @ApiOkResponse({ description: 'CSV file', schema: { type: 'string' } })
  @ApiErrors(400, 401, 403, 429)
  async export(
    @Query() q: CandidateFeedbackResultsQuery,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const csv = await this.results.exportCsv(q, user, req.ip);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="candidate-feedback-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    return csv;
  }

  @RequirePermission(PERMISSIONS.hiring.jobs)
  @Get('jobs/:id/candidate-feedback')
  @ApiOperation({
    summary: 'A job’s candidate feedback totals',
    description:
      `${WHAT} Needs Jobs → View. With full hiring access any job; otherwise only the caller’s own jobs (recruiter ` +
      `or hiring manager) — anything else is 404 job.not_found. The job’s totals only. ${ANON} BR-HIR-063/066.`,
  })
  @ApiOkResponse({ type: CandidateFeedbackSummaryResponse })
  @ApiErrors(400, 401, 403, 404)
  job(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.results.jobTotals(id, user);
  }
}
