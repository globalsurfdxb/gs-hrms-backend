import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Ip,
  Param,
  Post,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { MAX_FILE_BYTES, type MultipartUpload } from '../../../core/files/application/module-files.service.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { Public } from '../../../core/iam/access.decorators.js';
import { JoiningFormService } from '../application/joining-form.service.js';
import { SaveJoiningFormDto } from './dto/joining-form.dto.js';
import { JoiningFormDocumentsResponse, JoiningFormPageResponse } from './dto/joining-form.response.js';
import { JoiningLinkGuard } from './joining-link.guard.js';

/* The joiner's joining form page (O2, BR-ONB-002/003/022/025; security.md §5 "Link tokens"). Public on purpose (decided
   2026-12-22): the joiner has no account until approval; the 256-bit token in the X-Joining-Token header is the key
   (stored hashed, replaced by a new link, stopped by HR, dead after its last day or once the case is submitted,
   approved or discarded). Per-IP rate limits below; no bot check — as the offer and documents links. Every invalid
   link is the same 404. Writes still need the HRMS origin (OriginGuard). */

const TOKEN_HEADER = 'x-joining-token';
const READ_LIMIT = { default: { limit: 30, ttl: 60_000 } };
const SAVE_LIMIT = { default: { limit: 40, ttl: 60_000 } };
const SUBMIT_LIMIT = { default: { limit: 10, ttl: 60_000 } };
const FILE_LIMIT = { default: { limit: 20, ttl: 60_000 } };
const WHO =
  'Public — no sign-in. The joiner’s link token (from /onboarding/form/<token>) goes in the X-Joining-Token header. ' +
  'An unknown, replaced, stopped or closed link is 404 joining_form.invalid.';
const EDIT = 'Only until submitted (409 joining_form.submitted).';
const SLOT = {
  name: 'slot',
  example: 'passport-photo',
  description:
    'One of the page’s `documents[].slot` — UAE: passport-front, passport-back, emirates-id, residence-visa, ' +
    'education-certificate, passport-photo, casual-photo-1, casual-photo-2, medical-insurance; India: passport-front, ' +
    'passport-back, aadhaar-front, aadhaar-back, pan-card, bank-statement, education-certificate, passport-photo, ' +
    'casual-photo-1, casual-photo-2, insurance. Anything else is 404 document.not_found.',
};
const RECEIVED = 'A slot the HR team filled is 409 joining_form.document_received.';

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
      'link shows only the thank-you page; HR fills the case from the answers. BR-ONB-022 also needs the passport size ' +
      'photo attached (`documents.passport-photo`) and both pages of the passport (`documents.passport`) — in India ' +
      'both sides of the Aadhaar card (`documents.aadhaar`) — or neither.',
  })
  @ApiNoContentResponse()
  @ApiErrors(400, 403, 404, 409, 429)
  submit(@Headers(TOKEN_HEADER) token: string | undefined, @Body() dto: SaveJoiningFormDto, @Ip() ip: string) {
    return this.forms.submit(token, dto, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(FILE_LIMIT)
  @Post('documents/:slot')
  @HttpCode(200)
  // The link is checked before the multipart body is read: an invalid or submitted link never buffers a file.
  @UseGuards(JoiningLinkGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 0, fieldNameSize: 100, parts: 1 },
    }),
  )
  @ApiOperation({
    summary: 'Attach a document (joiner)',
    description:
      `${WHO} ${EDIT} ` +
      'BR-ONB-025: multipart form field `file` — PDF, PNG or JPG up to 10 MB, checked by content (400 ' +
      'file.type_not_allowed, 413 file.too_large); photo slots PNG or JPG only (400 onboarding.photo_type). It goes ' +
      'straight into the case’s document slot, where HR sees it. A slot holding the joiner’s own file gets the new ' +
      `one (the old file is deleted). ${RECEIVED} Never downloadable from the link. Audited with the IP. 503 ` +
      'file.storage_disabled when file storage is not set up.',
  })
  @ApiParam(SLOT)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } },
  })
  @ApiOkResponse({ type: JoiningFormDocumentsResponse })
  @ApiErrors(400, 403, 404, 409, 413, 429, 502, 503)
  uploadDocument(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Param('slot') slot: string,
    @UploadedFile() file: MultipartUpload | undefined,
    @Ip() ip: string,
  ) {
    return this.forms.uploadDocument(token, slot, file, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(FILE_LIMIT)
  @Delete('documents/:slot')
  @ApiOperation({
    summary: 'Remove a document (joiner)',
    description:
      `${WHO} ${EDIT} BR-ONB-025: only a file the joiner attached; it and its stored bytes are deleted. 404 ` +
      `document.not_found when the slot is empty. ${RECEIVED} Audited with the IP.`,
  })
  @ApiParam(SLOT)
  @ApiOkResponse({ type: JoiningFormDocumentsResponse })
  @ApiErrors(403, 404, 409, 429, 502, 503)
  removeDocument(@Headers(TOKEN_HEADER) token: string | undefined, @Param('slot') slot: string, @Ip() ip: string) {
    return this.forms.removeDocument(token, slot, ip);
  }
}
