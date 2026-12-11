import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { CandidateFeedbackFormsService } from '../application/candidate-feedback-forms.service.js';
import {
  CreateFeedbackFormDto,
  FeedbackFormActionDto,
  UpdateFeedbackFormDto,
} from './dto/candidate-feedback-form.dto.js';
import {
  FeedbackFormListResponse,
  FeedbackFormOptionsResponse,
  FeedbackFormResponse,
  FeedbackVersionResponse,
} from './dto/candidate-feedback-form.response.js';

/** D2 (decided 2026-12-11): the forms live in Hiring → Operations → Settings, like the email and letter templates — no
    new permission. Edit also covers adding, archiving and deleting. */
const FEATURE = PERMISSIONS.hiring.settings;
const WHO = '(by default HR and Super Admin edit, the Talent Acquisition Manager views) — anyone else gets 403.';
const WHAT =
  'A candidate feedback form is the candidate’s review of their interview experience — not the interviewer’s ' +
  'scorecard of the candidate.';

/* Candidate feedback forms (INTERVIEW_FEEDBACK_PLAN.md B1; BR-HIR-057/058). */
@ApiTags('Hiring · Candidate feedback forms')
@ApiCookieAuth()
@Controller('hiring/candidate-feedback/forms')
export class CandidateFeedbackFormsController {
  constructor(private readonly forms: CandidateFeedbackFormsService) {}

  @RequirePermission(FEATURE)
  @Get()
  @ApiOperation({
    summary: 'Candidate feedback forms',
    description: `Needs Operations → Settings ${WHO} ${WHAT} Every form, archived ones too, by name: the default, the current version and its number of questions.`,
  })
  @ApiOkResponse({ type: FeedbackFormListResponse })
  @ApiErrors(401, 403)
  list() {
    return this.forms.list();
  }

  // Before :id, so "options" is not read as an id.
  @RequirePermission(PERMISSIONS.hiring.jobs)
  @Get('options')
  @ApiOperation({
    summary: 'Feedback forms a job can use',
    description:
      'Needs Jobs → View. The picker on the job form (BR-HIR-059): forms that are not archived, by name; the default is ' +
      'pre-selected on a new job. Names only.',
  })
  @ApiOkResponse({ type: FeedbackFormOptionsResponse })
  @ApiErrors(401, 403)
  options() {
    return this.forms.options();
  }

  @RequirePermission(FEATURE)
  @Get(':id')
  @ApiOperation({
    summary: 'One candidate feedback form',
    description: `Needs Operations → Settings ${WHO} The current version with its questions and choices, every version (newest first), what uses the form and what the caller may do.`,
  })
  @ApiOkResponse({ type: FeedbackFormResponse })
  @ApiErrors(400, 401, 403, 404)
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.forms.get(id, user);
  }

  @RequirePermission(FEATURE)
  @Get(':id/versions/:version')
  @ApiOperation({
    summary: 'One version of a candidate feedback form',
    description: `Needs Operations → Settings ${WHO} An older version's questions and choices, to read answers given to it.`,
  })
  @ApiParam({ name: 'version', example: 1 })
  @ApiOkResponse({ type: FeedbackVersionResponse })
  @ApiErrors(400, 401, 403, 404)
  version(@Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number) {
    return this.forms.version(id, version);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post()
  @ApiOperation({
    summary: 'Add a candidate feedback form',
    description:
      `Needs Operations → Settings → Edit ${WHO} BR-HIR-057: 1–15 questions, each single or multiple choice with 2–10 ` +
      'different choices, required or not, and for multiple choice optional min / max picks; the final remarks box ' +
      'always ends the form. Plain text only. 400 candidate_feedback_form.invalid (details.path names the field), 409 ' +
      'candidate_feedback_form.name_taken. isDefault makes it the default (the previous default stops being one).',
  })
  @ApiCreatedResponse({ type: FeedbackFormResponse })
  @ApiErrors(400, 401, 403, 409)
  create(@Body() dto: CreateFeedbackFormDto, @CurrentUser() user: AuthUser) {
    return this.forms.create(dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Put(':id')
  @ApiOperation({
    summary: 'Change a candidate feedback form',
    description:
      `Needs Operations → Settings → Edit ${WHO} BR-HIR-058: the whole form is saved as the next version; feedback ` +
      'already asked for keeps the version it was given. Same checks as adding. Send the updatedAt you read (409 ' +
      'candidate_feedback_form.changed); an archived form is restored first (409 candidate_feedback_form.archived).',
  })
  @ApiOkResponse({ type: FeedbackFormResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  save(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateFeedbackFormDto, @CurrentUser() user: AuthUser) {
    return this.forms.save(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/default')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Make a feedback form the default',
    description: `Needs Operations → Settings → Edit ${WHO} The default is pre-selected on new jobs; the previous default stops being one. Not an archived form (409 candidate_feedback_form.archived).`,
  })
  @ApiOkResponse({ type: FeedbackFormResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  makeDefault(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FeedbackFormActionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.forms.makeDefault(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/archive')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Archive a feedback form',
    description: `Needs Operations → Settings → Edit ${WHO} D9: it can no longer be picked on a job; jobs already using it keep it until changed; versions and answers stay. Never the default (409 candidate_feedback_form.default).`,
  })
  @ApiOkResponse({ type: FeedbackFormResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  archive(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FeedbackFormActionDto, @CurrentUser() user: AuthUser) {
    return this.forms.archive(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/restore')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Restore an archived feedback form',
    description: `Needs Operations → Settings → Edit ${WHO} It can be picked on jobs again (409 candidate_feedback_form.not_archived otherwise).`,
  })
  @ApiOkResponse({ type: FeedbackFormResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  restore(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FeedbackFormActionDto, @CurrentUser() user: AuthUser) {
    return this.forms.restore(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Delete a feedback form',
    description: `Needs Operations → Settings → Edit ${WHO} D9: only a form no job and no candidate ever used, and not the default; anything else is archived instead (409 candidate_feedback_form.in_use with details.jobs and details.requests, or candidate_feedback_form.default).`,
  })
  @ApiNoContentResponse({ description: 'Deleted with its versions' })
  @ApiErrors(400, 401, 403, 404, 409)
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    await this.forms.remove(id, user);
  }
}
