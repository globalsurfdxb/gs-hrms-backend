import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser, HrmsRequest } from '../../../core/auth/auth-user.js';
import { MAX_FILE_BYTES, type MultipartUpload } from '../../../core/files/application/module-files.service.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { CandidateRetentionService } from '../application/candidate-retention.service.js';
import { CandidatesService } from '../application/candidates.service.js';
import { ApplicationDetailResponse } from './dto/application.response.js';
import { ApplyToJobDto, CandidateNoteDto, CandidateTagsDto } from './dto/candidate-actions.dto.js';
import { CandidateSummaryQuery, DuplicatesQuery, ListCandidatesQuery } from './dto/candidate-queries.js';
import {
  CandidateDetailResponse,
  CandidateListResponse,
  CandidateSummaryResponse,
  DuplicateCandidateResponse,
} from './dto/candidate.response.js';
import { CreateCandidateDto } from './dto/create-candidate.dto.js';
import { UpdateCandidateDto } from './dto/update-candidate.dto.js';
import { sendFile } from './send-file.js';

const FEATURE = PERMISSIONS.hiring.candidates;
const SALARY =
  'Salary appears only with full hiring access and for the hiring manager or recruiter of one of the candidate’s jobs.';
/** BR-HIR-022, shared by the routes on one candidate. */
const SCOPE =
  'With full hiring access (Jobs → View and Requisitions → View: Super Admin, HR, Talent Acquisition Manager) any ' +
  'candidate; otherwise only candidates on the caller’s own jobs (hiring manager or recruiter, BR-HIR-022), with ' +
  'only those applications; another candidate is 404.';

@ApiTags('Hiring · Candidates')
@ApiCookieAuth()
@Controller('hiring/candidates')
export class CandidatesController {
  constructor(
    private readonly candidates: CandidatesService,
    private readonly retention: CandidateRetentionService,
  ) {}

  @RequirePermission(FEATURE)
  @Get()
  @ApiOperation({
    summary: 'List candidates',
    description:
      `Needs Candidates → View. ${SCOPE} Newest first. Search ` +
      'q matches name, email, phone, company, title, city or an exact tag. stage = an application still in the ' +
      'pipeline there; exit = an application closed out that way (both: closed out from that stage). Job, stage and ' +
      'exit look only at applications the caller may see. No salary in the list.',
  })
  @ApiOkResponse({ type: CandidateListResponse })
  @ApiErrors(400, 401, 403)
  list(@Query() query: ListCandidatesQuery, @CurrentUser() user: AuthUser) {
    return this.candidates.list(query, user);
  }

  @RequirePermission(FEATURE, 'add')
  @Get('duplicates')
  @ApiOperation({
    summary: 'Find candidates with the same email or phone',
    description:
      'Needs Candidates → Add. For the add form’s "already in the system" warning: same email, or the same last 9 ' +
      'phone digits (7+ digits). At most 5 matches (BR-HIR-007), and only candidates the caller may see (BR-HIR-022).',
  })
  @ApiOkResponse({ type: [DuplicateCandidateResponse] })
  @ApiErrors(400, 401, 403)
  duplicates(@Query() query: DuplicatesQuery, @CurrentUser() user: AuthUser) {
    return this.candidates.duplicates(query, user);
  }

  @RequirePermission(FEATURE)
  @Get('summary')
  @ApiOperation({
    summary: 'Candidate counts',
    description:
      'Needs Candidates → View. The Candidates page counts over the same candidates the list shows (optionally one ' +
      'location) and only the applications the caller may see (BR-HIR-022): candidates, candidates still in the ' +
      'pipeline, candidates hired, and rejected applications.',
  })
  @ApiOkResponse({ type: CandidateSummaryResponse })
  @ApiErrors(400, 401, 403)
  summary(@Query() query: CandidateSummaryQuery, @CurrentUser() user: AuthUser) {
    return this.candidates.summary(query, user);
  }

  @RequirePermission(FEATURE)
  @Get(':id')
  @ApiOperation({
    summary: 'Get one candidate',
    description: `Needs Candidates → View. ${SCOPE} With notes and each application and its stage history. ${SALARY} Viewing salary is audited.`,
  })
  @ApiOkResponse({ type: CandidateDetailResponse })
  @ApiErrors(400, 401, 403, 404)
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.candidates.get(id, user);
  }

  @RequirePermission(FEATURE, 'add')
  @Post()
  @ApiOperation({
    summary: 'Add a candidate',
    description:
      'Needs Candidates → Add. With jobId (an OPEN job) the candidate is also added to that job at APPLIED and takes ' +
      'its location; otherwise locationId is required. Consent must be true. A candidate with the same email or ' +
      'phone returns 409 candidate.duplicate with details.candidateId — add that person to the job instead ' +
      '(BR-HIR-007, BR-HIR-008); if the caller may not see that person, the 409 has no details. Without full hiring ' +
      'access jobId is required (400 candidate.job_required) and must be one of the caller’s own jobs (404 ' +
      'otherwise). Sending salary needs salary access for that job (403 otherwise).',
  })
  @ApiCreatedResponse({ type: CandidateDetailResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  create(@Body() dto: CreateCandidateDto, @CurrentUser() user: AuthUser) {
    return this.candidates.create(dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Patch(':id')
  @ApiOperation({
    summary: 'Correct a candidate',
    description:
      `Needs Candidates → Edit. ${SCOPE} Send the updatedAt you read (409 candidate.changed). Fields left out keep ` +
      'their value; null clears an optional one. The rules of adding apply (BR-HIR-007): a new email or phone that ' +
      'another candidate has is 409 candidate.duplicate (details.candidateId only when the caller may see them); a ' +
      'referral needs an active employee as referrer, an agency source the agency. Location, currency, consent, tags ' +
      'and notes are not changed here. Salary needs salary access for one of the candidate’s jobs (403 ' +
      'candidate.salary_not_allowed). Emails not yet sent follow a new name or address (BR-HIR-047), except one with ' +
      'a private link (the offer link), which is skipped on a new address — send the offer again. Audited with the ' +
      'names of the fields changed, never their values.',
  })
  @ApiOkResponse({ type: CandidateDetailResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCandidateDto, @CurrentUser() user: AuthUser) {
    return this.candidates.update(id, dto, user);
  }

  @RequirePermission(FEATURE, 'add')
  @Post(':id/applications')
  @ApiOperation({
    summary: 'Add a candidate to a job',
    description:
      'Needs Candidates → Add. Only an OPEN job, once per job; starts at APPLIED (BR-HIR-008). Without full hiring ' +
      'access both the candidate and the job must be on the caller’s own jobs (404 otherwise). Returns the application.',
  })
  @ApiCreatedResponse({ type: ApplicationDetailResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  apply(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ApplyToJobDto, @CurrentUser() user: AuthUser) {
    return this.candidates.apply(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Put(':id/tags')
  @ApiOperation({
    summary: 'Replace a candidate’s tags',
    description: `Needs Candidates → Edit. ${SCOPE} The whole list, at most 20; trimmed and de-duplicated.`,
  })
  @ApiOkResponse({ type: CandidateDetailResponse })
  @ApiErrors(400, 401, 403, 404)
  setTags(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CandidateTagsDto, @CurrentUser() user: AuthUser) {
    return this.candidates.setTags(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/notes')
  @ApiOperation({
    summary: 'Add a note to a candidate',
    description: `Needs Candidates → Edit. ${SCOPE} Notes cannot be changed or deleted afterwards.`,
  })
  @ApiCreatedResponse({ type: CandidateDetailResponse })
  @ApiErrors(400, 401, 403, 404)
  addNote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CandidateNoteDto, @CurrentUser() user: AuthUser) {
    return this.candidates.addNote(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/cv')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 0, fieldNameSize: 100, parts: 1 },
    }),
  )
  @ApiOperation({
    summary: 'Upload a candidate’s CV',
    description:
      `Needs Candidates → Edit. ${SCOPE} BR-HIR-053: one current CV per candidate — a new one replaces it and the old ` +
      'file is deleted. Multipart form field `file`: PDF or DOCX only (no legacy .doc: it can carry macros and files are not malware-scanned — accepted risk, docs/files.md), up to 10 MB, checked by content (400 ' +
      'file.type_not_allowed, 413 file.too_large). cvName becomes the file’s name. Stored privately (core/files), ' +
      'audited with the file ids and size, never the name; 503 file.storage_disabled when file storage is not set up.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } },
  })
  @ApiOkResponse({ type: CandidateDetailResponse })
  @ApiErrors(400, 401, 403, 404, 413, 502, 503)
  uploadCv(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: MultipartUpload | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
  ) {
    return this.candidates.uploadCv(id, file, user, req.ip);
  }

  @RequirePermission(FEATURE)
  @Get(':id/cv')
  @ApiOperation({
    summary: 'Download a candidate’s CV',
    description:
      `Needs Candidates → View. ${SCOPE} BR-HIR-053: streamed through the API as an attachment, never a storage ` +
      'link; audited (file.downloaded). 404 candidate_cv.not_found when no CV file is uploaded (a cvName from ' +
      'before CV uploads has no file). Not malware-scanned (accepted risk): open it in a viewer.',
  })
  @ApiProduces('application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  @ApiOkResponse({ description: 'File bytes', schema: { type: 'string', format: 'binary' } })
  @ApiErrors(400, 401, 403, 404, 502, 503)
  async downloadCv(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
    @Res() res: Response,
  ): Promise<void> {
    const { file, bytes } = await this.candidates.downloadCv(id, user, req.ip);
    sendFile(res, file, bytes);
  }

  @RequirePermission(FEATURE, 'edit')
  @Delete(':id/cv')
  @ApiOperation({
    summary: 'Remove a candidate’s CV',
    description:
      `Needs Candidates → Edit. ${SCOPE} BR-HIR-053: the CV file and its stored bytes are deleted and cvName is ` +
      'cleared; audited. 404 candidate_cv.not_found when there is no CV file.',
  })
  @ApiOkResponse({ type: CandidateDetailResponse })
  @ApiErrors(400, 401, 403, 404, 502, 503)
  removeCv(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: HrmsRequest) {
    return this.candidates.removeCv(id, user, req.ip);
  }

  @RequirePermission(FEATURE, 'delete')
  @Post(':id/remove-data')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Remove a candidate’s personal data (on request)',
    description:
      `Needs Candidates → Delete and full hiring access (Jobs and Requisitions → View; else 403). ${SCOPE} Q10: what ` +
      'the daily retention job does 12 months after the last activity, now — for a candidate who asked. The candidate ' +
      'becomes "Removed candidate": name, contact details, city, company, title, salaries, visa, CV file, links, tags, ' +
      'notes, stage notes, interview notes, referee details, offer signature and letter text and their emails are ' +
      'cleared; applications and offers stay so jobs and reports still count them. Cannot be undone. 409 ' +
      'candidate.hired (hired: the data belongs to the employee record), candidate.in_process (an application in ' +
      'progress or on hold), candidate.removed. Audited (candidate.data_removed, counts only).',
  })
  @ApiOkResponse({ type: CandidateDetailResponse, description: 'The removed candidate, read-only' })
  @ApiErrors(400, 401, 403, 404, 409, 502, 503)
  async removeData(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: HrmsRequest) {
    await this.retention.removeNow(id, user, req.ip);
    return this.candidates.get(id, user);
  }
}
