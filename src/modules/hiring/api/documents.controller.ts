import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { DocumentsService } from '../application/documents.service.js';
import { RequestDocumentsDto, WaiveDocumentsDto } from './dto/document.dto.js';
import { ApplicationDocumentsResponse } from './dto/document.response.js';

/** Pre-offer documents use the Offers permission until Q3 says otherwise (spec §6). */
const FEATURE = PERMISSIONS.hiring.offers;
const SCOPE =
  'With full hiring access (Super Admin, HR, Talent Acquisition Manager) any application; otherwise only those on ' +
  'the caller’s own jobs (hiring manager or recruiter, BR-HIR-022) — anything else is 404.';
const STEP =
  'Step 5a-i: the request record and HR’s actions only — the candidate’s upload page, files, verify / send back and ' +
  'the background-verification referral come in step 5a-ii, so until then only a waiver clears the offer gate.';

@ApiTags('Hiring · Pre-offer documents')
@ApiCookieAuth()
@Controller('hiring/applications')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @RequirePermission(FEATURE)
  @Get(':id/documents')
  @ApiOperation({
    summary: 'Get an application’s pre-offer documents',
    description:
      `Needs Offers → View. ${SCOPE} The request (null until HR asks), its checklist, whether the offer may be ` +
      `created (cleared = VERIFIED or WAIVED, BR-HIR-011) and which buttons to show. ${STEP}`,
  })
  @ApiOkResponse({ type: ApplicationDocumentsResponse })
  @ApiErrors(400, 401, 403, 404)
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.documents.get(id, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/documents')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Request the documents (or request again)',
    description:
      `Needs Offers → Edit. ${SCOPE} BR-HIR-024: only for a candidate still in the pipeline at the HR interview or ` +
      'Offer stage, before any offer (409). The first call makes the request with the country’s checklist ' +
      '(BR-HIR-023); later calls keep it and set a new "send by" date (default five days ahead, not in the past). ' +
      `A verified, waived or declined request is not asked again (409 — reopen it). ${STEP}`,
  })
  @ApiOkResponse({ type: ApplicationDocumentsResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  request(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RequestDocumentsDto, @CurrentUser() user: AuthUser) {
    return this.documents.request(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/documents/waive')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Waive the document check',
    description:
      `Needs Offers → Edit. ${SCOPE} BR-HIR-025: skip the check with a reason (e.g. an internal move) — recorded and ` +
      'audited; the offer can then be created. Makes the request first when there is none. Same stage rules as ' +
      'requesting; not once verified, waived or declined (409).',
  })
  @ApiOkResponse({ type: ApplicationDocumentsResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  waive(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WaiveDocumentsDto, @CurrentUser() user: AuthUser) {
    return this.documents.waive(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/documents/reopen')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Reopen a waived or declined request',
    description:
      `Needs Offers → Edit. ${SCOPE} BR-HIR-025: back to REQUESTED so the documents are collected after all. Not ` +
      'once an offer exists, which relied on the check (409); 404 when nothing was requested.',
  })
  @ApiOkResponse({ type: ApplicationDocumentsResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  reopen(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.documents.reopen(id, user);
  }
}
