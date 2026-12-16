import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { OffersService } from '../application/offers.service.js';
import {
  CreateOfferDto,
  ExtendOfferDto,
  ListOffersQuery,
  OfferSummaryQuery,
  PrepareOfferLetterDto,
  RecordOfferResponseDto,
  WithdrawAcceptanceDto,
} from './dto/offer.dto.js';
import {
  OfferDetailResponse,
  OfferListResponse,
  OfferSentResponse,
  OfferSummaryResponse,
} from './dto/offer.response.js';
import { sendPdf } from './letters.controller.js';

const FEATURE = PERMISSIONS.hiring.offers;
/** BR-HIR-022 and the salary rule, shared by every offer route. */
const SCOPE =
  'With full hiring access (Super Admin, HR, Talent Acquisition Manager) any offer; otherwise only those on the ' +
  'caller’s own jobs (hiring manager or recruiter, BR-HIR-022) — anything else is 404. Salary (lines, total, ' +
  'over-budget flag, India breakup, the letter) is included only for full access or the job’s hiring manager or ' +
  'recruiter; a view of it is audited.';

@ApiTags('Hiring · Offers')
@ApiCookieAuth()
@Controller('hiring')
export class OffersController {
  constructor(private readonly offers: OffersService) {}

  @RequirePermission(FEATURE)
  @Get('offers')
  @ApiOperation({
    summary: 'List offers',
    description:
      `Needs Offers → View. ${SCOPE} Newest first; filter by status, location, job or application (the candidate ` +
      'page), or search by candidate name or offer code.',
  })
  @ApiOkResponse({ type: OfferListResponse })
  @ApiErrors(400, 401, 403)
  list(@Query() query: ListOffersQuery, @CurrentUser() user: AuthUser) {
    return this.offers.list(query, user);
  }

  @RequirePermission(FEATURE)
  @Get('offers/summary')
  @ApiOperation({
    summary: 'Offers page counts',
    description:
      'Needs Offers → View. Counts over the offers and applications the caller may see (BR-HIR-022): offers, ' +
      'awaiting reply, accepted, accepted without an employee yet, and candidates at Offer waiting for one.',
  })
  @ApiOkResponse({ type: OfferSummaryResponse })
  @ApiErrors(400, 401, 403)
  summary(@Query() query: OfferSummaryQuery, @CurrentUser() user: AuthUser) {
    return this.offers.summary(query, user);
  }

  @RequirePermission(FEATURE)
  @Get('offers/:id')
  @ApiOperation({
    summary: 'Get one offer',
    description: `Needs Offers → View. ${SCOPE} With the timeline, the prepared letter and viewer.actions.`,
  })
  @ApiOkResponse({ type: OfferDetailResponse })
  @ApiErrors(400, 401, 403, 404)
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.offers.get(id, user);
  }

  @RequirePermission(FEATURE, 'add')
  @Post('applications/:id/offer')
  @ApiOperation({
    summary: 'Create an offer',
    description:
      `Needs Offers → Add. ${SCOPE} BR-HIR-011: the candidate at the Offer stage and still in the pipeline, on a job ` +
      'that is not closed or filled; pre-offer documents VERIFIED or WAIVED (409 offer.documents_not_cleared); one ' +
      'offer per application (409 offer.exists). Basic (the first line) above zero; joining not in the past in the ' +
      'location’s timezone; expiry on or before joining. Company, location and currency come from the job; above ' +
      'the requisition’s maximum budget is flagged (overBudget), not refused. Starts as DRAFT.',
  })
  @ApiCreatedResponse({ type: OfferDetailResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  create(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateOfferDto, @CurrentUser() user: AuthUser) {
    return this.offers.create(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('offers/:id/letter')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Prepare the offer letter',
    description:
      `Needs Offers → Edit. ${SCOPE} Without \`html\`: the server fills in the template in use for the offer’s ` +
      'location and issuing company — the company’s own (where the location keeps letters per company), else the ' +
      'location’s, else the built-in UAE / India letter (BR-HIR-029) — with the location’s signatory, and keeps it on ' +
      'the offer with the template version and signatory used. Optionally issue it from another active company of the ' +
      'location. With `html`: HR’s own wording of the prepared letter, sanitised by the server and flagged ' +
      '`letterEdited` (BR-HIR-032); unfilled {{fields}} still block sending. Only while DRAFT (409 ' +
      'offer.letter_locked — withdraw the link to change a sent letter).',
  })
  @ApiOkResponse({ type: OfferDetailResponse })
  @ApiErrors(400, 401, 403, 404, 409, 413)
  prepareLetter(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PrepareOfferLetterDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.offers.prepareLetter(id, dto, user);
  }

  @RequirePermission(FEATURE)
  @Get('offers/:id/letter.pdf')
  @ApiOperation({
    summary: 'Download the offer letter as a PDF',
    description:
      `Needs Offers → View. ${SCOPE} The prepared letter with the letterhead and footer on every page (A4, real ` +
      'text) — with the candidate’s e-signature block once they accepted on the link (BR-HIR-034). ' +
      'It carries the salary table, so it needs salary access (403 offer.salary_required) and every download ' +
      'is audited. 409 offer.letter_required before a letter is prepared; 503 pdf.unavailable when the PDF converter ' +
      'is not reachable.',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ description: 'The PDF', schema: { type: 'string', format: 'binary' } })
  @ApiErrors(400, 401, 403, 404, 409, 502, 503)
  async letterPdf(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const { pdf, fileName } = await this.offers.letterPdf(id, user);
    sendPdf(res, pdf, fileName);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('offers/:id/send')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send the offer (or send again)',
    description:
      `Needs Offers → Edit. ${SCOPE} BR-HIR-012: DRAFT → SENT (or SENT again) with a prepared letter that has no ` +
      'unfilled field; the candidate still at Offer on a job that is not closed or filled; the expiry date not passed in ' +
      'the location (409 offer.expiry_passed, BR-HIR-050). While SENT the candidate ' +
      'cannot be rejected, withdrawn, put on hold or moved out of Offer (BR-HIR-009). Returns the candidate’s private ' +
      'link in `linkUrl` — shown only in this response (only its hash is kept); HR emails it until step 8 sends ' +
      'mail. Sending again issues a new link and the earlier one stops working (BR-HIR-034).',
  })
  @ApiOkResponse({ type: OfferSentResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  send(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.offers.send(id, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('offers/:id/extend')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Extend an offer (new expiry date, re-issued)',
    description:
      `Needs Offers → Edit. ${SCOPE} BR-HIR-052: a SENT or EXPIRED offer gets a new expiry date — today or later in ` +
      'the location, after the current one, on or before the joining date (400 offer.expiry_in_past / ' +
      'offer.expiry_not_later / offer.expiry_after_joining; offer.invalid_date for an impossible day) — and is re-issued: the letter is prepared again from the ' +
      'template with the new date, the offer is SENT with a new link (the earlier link stops working; the candidate ' +
      'downloads the new letter before answering) and the Offer sent email is made again. The candidate must still be ' +
      'at Offer on an open job (409). A letter edited by hand is replaced only with `replaceEditedLetter: true` (else 409 ' +
      'offer.letter_edited), so the screen asks first. Returns `linkUrl` once, as send does.',
  })
  @ApiOkResponse({ type: OfferSentResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  extend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ExtendOfferDto, @CurrentUser() user: AuthUser) {
    return this.offers.extend(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('offers/:id/withdraw-link')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Withdraw a sent offer',
    description:
      `Needs Offers → Edit. ${SCOPE} BR-HIR-027: SENT or EXPIRED → DRAFT, so the letter can be ` +
      'changed or the candidate taken out of the pipeline (an expired offer cannot be sent again, BR-HIR-050). The candidate’s link stops working at once (BR-HIR-034). ' +
      'Only a SENT or EXPIRED offer (409).',
  })
  @ApiOkResponse({ type: OfferDetailResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  withdrawLink(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.offers.withdrawLink(id, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('offers/:id/response')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Record the candidate’s answer',
    description:
      `Needs Offers → Edit. ${SCOPE} BR-HIR-028: HR records ACCEPTED or DECLINED on a SENT or EXPIRED offer (Q6), ` +
      'with an optional note as evidence. BR-HIR-013: accepting makes the candidate HIRED, fills a position and ' +
      'marks the job FILLED when every position is (409 when the job is closed or filled); declining takes the ' +
      'candidate out as WITHDRAWN "Offer declined".',
  })
  @ApiOkResponse({ type: OfferDetailResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  recordResponse(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecordOfferResponseDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.offers.recordResponse(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('offers/:id/withdraw-acceptance')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Withdraw an accepted offer (candidate backed out)',
    description:
      `Needs Offers → Edit. ${SCOPE} BR-HIR-013: only an ACCEPTED offer with no employee record yet, with a reason. ` +
      'The offer becomes DECLINED, the candidate WITHDRAWN at Offer, the position is freed and a FILLED job opens ' +
      'again.',
  })
  @ApiOkResponse({ type: OfferDetailResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  withdrawAcceptance(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WithdrawAcceptanceDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.offers.withdrawAcceptance(id, dto, user);
  }
}
