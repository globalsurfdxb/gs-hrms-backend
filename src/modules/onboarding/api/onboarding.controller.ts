import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { OnboardingService } from '../application/onboarding.service.js';
import {
  ApproveOnboardingDto,
  DiscardOnboardingQuery,
  OnboardingVersionDto,
  SendBackOnboardingDto,
  ListOnboardingQuery,
  SalaryPreviewDto,
  SaveOnboardingDto,
  StartOnboardingDto,
} from './dto/onboarding.dto.js';
import {
  OnboardingListResponse,
  OnboardingResponse,
  OnboardingSummaryResponse,
  ReadyOffersResponse,
  SalaryPreviewResponse,
} from './dto/onboarding.response.js';

const FEATURE = PERMISSIONS.employee.onboarding;
const SECRETS =
  'Identity and bank need Identity & bank → View (masked; null without it); salary needs Salary → View (null ' +
  'without it).';

/* Onboarding cases, O1a (spec onboarding-offboarding.md Part A, decisions D1–D14 of 2026-12-04). Every location (D5). */
@ApiTags('Onboarding')
@ApiCookieAuth()
@Controller('onboarding')
export class OnboardingController {
  constructor(private readonly onboarding: OnboardingService) {}

  @RequirePermission(FEATURE)
  @Get()
  @ApiOperation({
    summary: 'List onboarding cases',
    description:
      'Needs Onboarding → View. Every location; newest change first. Discarded cases only with status=DISCARDED.',
  })
  @ApiOkResponse({ type: OnboardingListResponse })
  @ApiErrors(400, 401, 403)
  list(@Query() q: ListOnboardingQuery) {
    return this.onboarding.list(q);
  }

  @RequirePermission(FEATURE)
  @Get('summary')
  @ApiOperation({
    summary: 'Onboarding tiles',
    description: 'Needs Onboarding → View. In progress, awaiting approval, starting in 30 days, average progress.',
  })
  @ApiOkResponse({ type: OnboardingSummaryResponse })
  @ApiErrors(401, 403)
  summary() {
    return this.onboarding.summary();
  }

  @RequirePermission(FEATURE, 'add')
  @Get('ready-offers')
  @ApiOperation({
    summary: 'Accepted offers ready to onboard',
    description:
      'Needs Onboarding → Add, Offers → View and full hiring access (403 onboarding.offers_required). Accepted offers with no employee ' +
      'and no open onboarding.',
  })
  @ApiOkResponse({ type: ReadyOffersResponse })
  @ApiErrors(401, 403)
  readyOffers(@CurrentUser() user: AuthUser) {
    return this.onboarding.readyOffers(user);
  }

  @RequirePermission(FEATURE, 'add')
  @Post()
  @ApiOperation({
    summary: 'Start an onboarding',
    description:
      'Needs Onboarding → Add. From an accepted offer (also needs Offers → View and full hiring access; prefilled, BR-ONB-016) — 404 ' +
      'offer.not_found, 409 onboarding.offer_not_accepted / offer_linked / exists (details.onboardingId) — or by ' +
      'hand with a work location and a name (D11; 400 onboarding.start_invalid / invalid_location).',
  })
  @ApiCreatedResponse({ type: OnboardingResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  start(@Body() dto: StartOnboardingDto, @CurrentUser() user: AuthUser) {
    return this.onboarding.start(dto, user);
  }

  @RequirePermission(FEATURE)
  @Get(':id')
  @ApiOperation({
    summary: 'Get an onboarding case',
    description: `Needs Onboarding → View. Every step's answers and the history. ${SECRETS}`,
  })
  @ApiOkResponse({ type: OnboardingResponse })
  @ApiErrors(400, 401, 403, 404)
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.onboarding.get(id, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Patch(':id')
  @ApiOperation({
    summary: 'Save wizard steps',
    description:
      'Needs Onboarding → Edit; a DRAFT or SENT_BACK case (409 onboarding.not_editable). Send updatedAt from your ' +
      'last read (409 onboarding.changed). Each section sent replaces the stored one; a secret left out keeps its ' +
      'value, "" clears it (BR-ONB-017). Identity, bank and document details need Identity & bank → Edit, salary ' +
      'needs Salary → Edit (403). Formats and required fields are checked at submit, not here. A new work location ' +
      '(by-hand cases only, 409 onboarding.location_from_offer) clears what depends on it — and needs Edit on any ' +
      'identity, bank, document or salary data it would clear (403).',
  })
  @ApiOkResponse({ type: OnboardingResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  save(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveOnboardingDto, @CurrentUser() user: AuthUser) {
    return this.onboarding.save(id, dto, user);
  }

  @RequirePermission(FEATURE)
  @Post(':id/salary-preview')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Preview statutory salary figures',
    description:
      'Needs Onboarding → View and Salary → View. The statutory deductions and indicative figures for the typed ' +
      "lines at the case's location (BR-ONB-007). Nothing is saved.",
  })
  @ApiOkResponse({ type: SalaryPreviewResponse })
  @ApiErrors(400, 401, 403, 404)
  salaryPreview(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SalaryPreviewDto, @CurrentUser() user: AuthUser) {
    return this.onboarding.salaryPreview(id, dto, user);
  }

  @RequirePermission(FEATURE, 'add')
  @Post(':id/submit')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Submit an onboarding: create the employee',
    description:
      'Needs Onboarding → Add; a DRAFT (409 onboarding.not_draft); the updatedAt you read (409 onboarding.changed). ' +
      "Every step is checked (D7: the wizard's required fields, age ≥ 18, and every rule the employee pages apply): 400 " +
      'onboarding.incomplete with details.problems [{ step, field, message }]. Then, in one transaction: the employee ' +
      'is created (status ONBOARDING, role Employee, code GS-NNN — BR-ONB-011, probation end BR-ONB-012) with profile, ' +
      'lists, identity & bank (encrypted) and salary (statutory deductions computed, BR-ONB-007), and the offer is ' +
      'linked to the employee (BR-ONB-015; 409 onboarding.offer_linked when it no longer can be). → PENDING_APPROVAL.',
  })
  @ApiOkResponse({ type: OnboardingResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  submit(@Param('id', ParseUUIDPipe) id: string, @Body() dto: OnboardingVersionDto, @CurrentUser() user: AuthUser) {
    return this.onboarding.submit(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Approve an onboarding',
    description:
      'Needs Onboarding → Edit; PENDING_APPROVAL (409 onboarding.not_pending); not the person who submitted or last ' +
      'resubmitted it (403 onboarding.own_submission, BR-ONB-014). The employee becomes ACTIVE (D2) with the ' +
      'requested role (D6): you must hold every permission of that role (403 role.assign_exceeds_own, BR-IAM-006), ' +
      'and Super Admin or HR needs a Super Admin approver (403 onboarding.privileged_role, BR-ONB-013); a role change ' +
      "ends the employee's sessions. The case keeps only its settings — the answers now live on the employee.",
  })
  @ApiOkResponse({ type: OnboardingResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveOnboardingDto, @CurrentUser() user: AuthUser) {
    return this.onboarding.approve(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/send-back')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send an onboarding back',
    description:
      'Needs Onboarding → Edit; PENDING_APPROVAL (409 onboarding.not_pending); not the submitter (403 ' +
      'onboarding.own_submission). A note is required. → SENT_BACK: it can be saved again and resubmitted; the ' +
      'employee stays ONBOARDING.',
  })
  @ApiOkResponse({ type: OnboardingResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  sendBack(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SendBackOnboardingDto, @CurrentUser() user: AuthUser) {
    return this.onboarding.sendBack(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':id/resubmit')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Resubmit a sent-back onboarding',
    description:
      'Needs Onboarding → Edit; SENT_BACK (409 onboarding.not_sent_back). Checked again like submit (400 ' +
      "onboarding.incomplete); the employee's record is replaced with the corrected one (BR-ONB-006). → " +
      'PENDING_APPROVAL; you become the submitter, so someone else must decide.',
  })
  @ApiOkResponse({ type: OnboardingResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  resubmit(@Param('id', ParseUUIDPipe) id: string, @Body() dto: OnboardingVersionDto, @CurrentUser() user: AuthUser) {
    return this.onboarding.resubmit(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Discard a draft onboarding',
    description:
      'Needs Onboarding → Edit for a case you started, Delete for anyone else’s (403 ' +
      'onboarding.discard_not_allowed). DRAFT only (409 onboarding.not_draft — after submit, use Offboarding, D14). ' +
      'The case stays in the history; its answers are wiped.',
  })
  @ApiNoContentResponse({ description: 'Discarded' })
  @ApiErrors(400, 401, 403, 404, 409)
  discard(@Param('id', ParseUUIDPipe) id: string, @Query() q: DiscardOnboardingQuery, @CurrentUser() user: AuthUser) {
    return this.onboarding.discard(id, q, user);
  }
}
