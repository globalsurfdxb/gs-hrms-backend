import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiParam, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser, HrmsRequest } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { DocumentsService } from '../application/documents.service.js';
import { RequestDocumentsDto, ReviewNoteDto, WaiveDocumentsDto } from './dto/document.dto.js';
import { ApplicationDocumentsResponse } from './dto/document.response.js';

/** Pre-offer documents use the Offers permission until Q3 says otherwise (spec §6). */
const FEATURE = PERMISSIONS.hiring.offers;
const SCOPE =
  'With full hiring access (Super Admin, HR, Talent Acquisition Manager) any application; otherwise only those on ' +
  'the caller’s own jobs (hiring manager or recruiter, BR-HIR-022) — anything else is 404.';
const STEP =
  'Step 5a-ii: the candidate answers on their private link (linkUrl, shown once); HR reviews what they submitted ' +
  '(verify / send back each item and the referral, then complete the review — VERIFIED clears the offer gate).';
const REVIEW =
  'BR-HIR-024 (D1): only while the request is SUBMITTED (409 documents.not_submitted) and the candidate is still in ' +
  'the pipeline before any offer (409). A decision may be changed until the review is completed. Audited.';
const KEY = {
  name: 'key',
  example: 'passport',
  description: 'A checklist item (request.items[].key); anything else is 404 document_item.not_found',
};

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

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/documents/items/:key/verify')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Verify a document item',
    description:
      `Needs Offers → Edit. ${SCOPE} ${REVIEW} Only an item with files (409 documents.item_empty — an empty optional ` +
      'item is skipped, D3). A verified item is locked for the candidate.',
  })
  @ApiParam(KEY)
  @ApiOkResponse({ type: ApplicationDocumentsResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  verifyItem(@Param('id', ParseUUIDPipe) id: string, @Param('key') key: string, @CurrentUser() user: AuthUser) {
    return this.documents.verifyItem(id, key, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/documents/items/:key/send-back')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send a document item back',
    description:
      `Needs Offers → Edit. ${SCOPE} ${REVIEW} Needs a note for the candidate (1–500 characters, 400 ` +
      'documents.note_required). Only an item with files (409 documents.item_empty).',
  })
  @ApiParam(KEY)
  @ApiOkResponse({ type: ApplicationDocumentsResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  sendBackItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('key') key: string,
    @Body() dto: ReviewNoteDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.documents.sendBackItem(id, key, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/documents/referral/verify')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Verify the background-verification referral',
    description: `Needs Offers → Edit. ${SCOPE} ${REVIEW} A verified referral is locked for the candidate.`,
  })
  @ApiOkResponse({ type: ApplicationDocumentsResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  verifyReferral(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.documents.verifyReferral(id, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/documents/referral/send-back')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send the referral back',
    description: `Needs Offers → Edit. ${SCOPE} ${REVIEW} Needs a note for the candidate (1–500 characters).`,
  })
  @ApiOkResponse({ type: ApplicationDocumentsResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  sendBackReferral(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewNoteDto, @CurrentUser() user: AuthUser) {
    return this.documents.sendBackReferral(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/documents/review/complete')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Complete the review',
    description:
      `Needs Offers → Edit. ${SCOPE} D1: every item with files and the referral must be decided (409 ` +
      'documents.review_incomplete with details.undecided). All verified → VERIFIED: the offer may be created and ' +
      'the link stops. Anything sent back → NEEDS_CHANGES: the candidate fixes it on the same link and submits again. ' +
      'Audited.',
  })
  @ApiOkResponse({ type: ApplicationDocumentsResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  completeReview(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.documents.completeReview(id, user);
  }

  @RequirePermission(FEATURE)
  @Get(':id/documents/files/:fileId')
  @ApiOperation({
    summary: 'Download a file the candidate attached',
    description:
      `Needs Offers → View. ${SCOPE} Any status, until the files are deleted (Q20). Streamed through the API as an ` +
      'attachment, never a storage link; audited (file.downloaded). 404 document_file.not_found when the file is not ' +
      'on this application. Not scanned for malware (accepted risk, docs/files.md) — open it in the browser’s viewer.',
  })
  @ApiParam({ name: 'fileId', format: 'uuid' })
  @ApiProduces('application/pdf', 'image/png', 'image/jpeg')
  @ApiOkResponse({ description: 'File bytes', schema: { type: 'string', format: 'binary' } })
  @ApiErrors(400, 401, 403, 404, 502, 503)
  async download(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
    @Res() res: Response,
  ): Promise<void> {
    const { file, bytes } = await this.documents.download(id, fileId, user, req.ip);
    const encodedName = encodeURIComponent(file.originalName).replaceAll("'", '%27');
    res
      .status(200)
      .set({
        'Content-Type': file.contentType,
        'Content-Length': String(bytes.byteLength),
        'Content-Disposition': `attachment; filename*=UTF-8''${encodedName}`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      })
      .send(bytes);
  }
}
