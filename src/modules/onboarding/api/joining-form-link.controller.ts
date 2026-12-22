import { Body, Controller, Get, Headers, HttpCode, Ip, Post, Put } from '@nestjs/common';
import { ApiHeader, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { Public } from '../../../core/iam/access.decorators.js';
import { JoiningFormService } from '../application/joining-form.service.js';
import { SaveJoiningFormDto } from './dto/joining-form.dto.js';
import { JoiningFormPageResponse } from './dto/joining-form.response.js';

/* The joiner's joining form page (O2, BR-ONB-002/003/022; security.md §5 "Link tokens"). Public on purpose (decided
   2026-12-22): the joiner has no account until approval; the 256-bit token in the X-Joining-Token header is the key
   (stored hashed, replaced by a new link, stopped by HR, dead after its last day or once the case is submitted,
   approved or discarded). Per-IP rate limits below; no bot check — as the offer and documents links. Every invalid
   link is the same 404. Writes still need the HRMS origin (OriginGuard). */

const TOKEN_HEADER = 'x-joining-token';
const READ_LIMIT = { default: { limit: 30, ttl: 60_000 } };
const SAVE_LIMIT = { default: { limit: 40, ttl: 60_000 } };
const SUBMIT_LIMIT = { default: { limit: 10, ttl: 60_000 } };
const WHO =
  'Public — no sign-in. The joiner’s link token (from /onboarding/form/<token>) goes in the X-Joining-Token header. ' +
  'An unknown, replaced, stopped or closed link is 404 joining_form.invalid.';
const EDIT = 'Only until submitted (409 joining_form.submitted).';

@ApiTags('Onboarding · Joining form (joiner, public)')
@ApiHeader({ name: 'X-Joining-Token', required: true, description: 'The token from the joiner’s joining form link' })
@Controller('public/joining-form')
export class JoiningFormLinkController {
  constructor(private readonly forms: JoiningFormService) {}

  // Public: the joiner has no account yet; the hashed 256-bit link token authorises (security.md §5, O2).
  @Public()
  @Throttle(READ_LIMIT)
  @Get()
  @ApiOperation({
    summary: 'Open the joining form (joiner)',
    description:
      `${WHO} The joiner’s name, the company, job title, joining date, complete-by date, the work location (it decides ` +
      'which identity and bank fields are asked: UAE passport and IBAN, India Aadhaar, PAN, IFSC and PF) and the ' +
      'answers saved so far. Secrets (passport, Emirates ID, Aadhaar, PAN, account number, UAN) are never sent back — ' +
      '`saved` says which hold a value. Once submitted: status SUBMITTED and no answers (show the thank-you page). ' +
      'Every open is audited with the IP; the first marks the form OPENED for HR.',
  })
  @ApiOkResponse({ type: JoiningFormPageResponse })
  @ApiErrors(404, 429)
  open(@Headers(TOKEN_HEADER) token: string | undefined, @Ip() ip: string) {
    return this.forms.open(token, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(SAVE_LIMIT)
  @Put()
  @HttpCode(204)
  @ApiOperation({
    summary: 'Save answers (joiner)',
    description:
      `${WHO} ${EDIT} Lenient — types and lengths only; the rules are checked at submit. Each section sent replaces ` +
      'the saved one; a secret left out keeps its saved value, "" clears it. Save on blur or after a pause, not on ' +
      'every key (rate limit 40 a minute). Audited by section name, never the values.',
  })
  @ApiNoContentResponse()
  @ApiErrors(400, 403, 404, 409, 429)
  save(@Headers(TOKEN_HEADER) token: string | undefined, @Body() dto: SaveJoiningFormDto, @Ip() ip: string) {
    return this.forms.save(token, dto, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(SUBMIT_LIMIT)
  @Post('submit')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Submit the joining form (joiner)',
    description:
      `${WHO} ${EDIT} Sections in the body are saved first (kept even when the submit is refused); then every answer ` +
      'is checked with the joining form’s rules (BR-ONB-022) — 400 joining_form.incomplete with `details.problems` ' +
      '(`field` such as `personal.dob`, `bank.accountNumber`, `emergency.0.mobile`, and `message`). After submit the ' +
      'link shows only the thank-you page; HR fills the case from the answers.',
  })
  @ApiNoContentResponse()
  @ApiErrors(400, 403, 404, 409, 429)
  submit(@Headers(TOKEN_HEADER) token: string | undefined, @Body() dto: SaveJoiningFormDto, @Ip() ip: string) {
    return this.forms.submit(token, dto, ip);
  }
}
