import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Ip,
  Param,
  ParseUUIDPipe,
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
import { DocumentsLinkService } from '../application/documents-link.service.js';
import { DocsLinkGuard } from './docs-link.guard.js';
import { DeclineDocumentsDto, SaveDocumentsDraftDto, UploadDocumentFileDto } from './dto/documents-link.dto.js';
import { DocumentsLinkResponse } from './dto/documents-link.response.js';

/* The candidate's pre-offer documents page (step 5a-ii, BR-HIR-023, 024, 026; security.md §5 "Documents link"). Public
   on purpose (Q18, decided 2026-12-10): the candidate has no account; the 256-bit token in the X-Docs-Token header is
   the key (stored hashed, replaced on every request / request again / reopen, dead once verified, waived or declined,
   when the application ends or an offer exists). Per-IP rate limits below; no bot check (D4 — as the offer link);
   every invalid link is the same 404. Writes still need the HRMS origin (OriginGuard). */

const TOKEN_HEADER = 'x-docs-token';
const READ_LIMIT = { default: { limit: 30, ttl: 60_000 } };
const DRAFT_LIMIT = { default: { limit: 30, ttl: 60_000 } };
const FILE_LIMIT = { default: { limit: 20, ttl: 60_000 } };
const ACTION_LIMIT = { default: { limit: 10, ttl: 60_000 } };
const WHO =
  'Public — no sign-in. The candidate’s link token (from /offer/documents/<token>) goes in the X-Docs-Token header. ' +
  'An unknown, replaced or closed link is 404 docs_link.invalid.';
const EDIT =
  'Only while REQUESTED, OPENED or NEEDS_CHANGES (409 docs_link.submitted while HR reviews); a verified item never ' +
  'changes (409 docs_link.item_verified).';

@ApiTags('Hiring · Documents link (candidate, public)')
@ApiHeader({ name: 'X-Docs-Token', required: true, description: 'The token from the candidate’s documents link' })
@Controller('public/documents')
export class DocumentsLinkController {
  constructor(private readonly link: DocumentsLinkService) {}

  // Public: the candidate has no account; the hashed 256-bit link token authorises (security.md §5, Q18).
  @Public()
  @Throttle(READ_LIMIT)
  @Get()
  @ApiOperation({
    summary: 'Open the documents page (candidate)',
    description:
      `${WHO} The checklist of the job’s country with each item’s status, HR’s note on anything sent back and the ` +
      'names and sizes of the files attached (never a download), the referral and the limits. Every open is audited ' +
      'with the IP; the first marks the request OPENED.',
  })
  @ApiOkResponse({ type: DocumentsLinkResponse })
  @ApiErrors(404, 429)
  open(@Headers(TOKEN_HEADER) token: string | undefined, @Ip() ip: string) {
    return this.link.open(token, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(DRAFT_LIMIT)
  @Put('draft')
  @ApiOperation({
    summary: 'Save answers (candidate)',
    description:
      `${WHO} ${EDIT} Willing (yes) and the background-verification referral: name, designation (≤120 characters), ` +
      'phone of 7–15 digits (400 docs_link.phone_invalid). Only the fields sent change; null or "" clears one. Save ' +
      'on blur or after a pause, not on every key (rate limit 30 a minute). Audited by field name, never the values.',
  })
  @ApiOkResponse({ type: DocumentsLinkResponse })
  @ApiErrors(400, 403, 404, 409, 429)
  saveDraft(@Headers(TOKEN_HEADER) token: string | undefined, @Body() dto: SaveDocumentsDraftDto, @Ip() ip: string) {
    return this.link.saveDraft(token, dto, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(FILE_LIMIT)
  @Post('files')
  @HttpCode(200)
  // The link is checked before the multipart body is read (security check M1): an invalid link never buffers a file.
  @UseGuards(DocsLinkGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 1, fieldNameSize: 100, fieldSize: 100, parts: 2 },
    }),
  )
  @ApiOperation({
    summary: 'Attach a file to an item (candidate)',
    description:
      `${WHO} ${EDIT} Multipart form: \`itemKey\` and \`file\` — PDF, PNG or JPG up to ` +
      '10 MB, checked by content (400 file.type_not_allowed, 413 file.too_large); at most five files per item (409 ' +
      'docs_link.too_many_files). A sent-back item becomes RECEIVED again. Audited with the IP. 503 ' +
      'file.storage_disabled when file storage is not set up.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['itemKey', 'file'],
      properties: { itemKey: { type: 'string', example: 'passport' }, file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOkResponse({ type: DocumentsLinkResponse })
  @ApiErrors(400, 403, 404, 409, 413, 429, 502, 503)
  addFile(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Body() dto: UploadDocumentFileDto,
    @UploadedFile() file: MultipartUpload | undefined,
    @Ip() ip: string,
  ) {
    return this.link.addFile(token, dto.itemKey, file, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(FILE_LIMIT)
  @Delete('files/:fileId')
  @ApiOperation({
    summary: 'Remove a file (candidate)',
    description:
      `${WHO} ${EDIT} The file and its stored bytes are deleted; audited with the IP. 404 document_file.not_found ` +
      'when the file is not on this request.',
  })
  @ApiParam({ name: 'fileId', format: 'uuid' })
  @ApiOkResponse({ type: DocumentsLinkResponse })
  @ApiErrors(400, 403, 404, 409, 429, 502, 503)
  removeFile(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @Ip() ip: string,
  ) {
    return this.link.removeFile(token, fileId, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(ACTION_LIMIT)
  @Post('submit')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Submit the documents (candidate)',
    description:
      `${WHO} BR-HIR-024: needs willing = yes, at least one file on every required item, every sent-back item ` +
      'changed and a complete referral — otherwise 400 docs_link.incomplete with `details.problems` (a list in ' +
      'words). The request becomes SUBMITTED and is read-only while HR reviews it. Audited with the IP.',
  })
  @ApiOkResponse({ type: DocumentsLinkResponse })
  @ApiErrors(400, 403, 404, 409, 429)
  submit(@Headers(TOKEN_HEADER) token: string | undefined, @Ip() ip: string) {
    return this.link.submit(token, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(ACTION_LIMIT)
  @Post('decline')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Decline to share the documents (candidate)',
    description:
      `${WHO} BR-HIR-026: an optional reason (≤500 characters). The request becomes DECLINED and the link stops ` +
      'working; HR may reopen it. The candidate stays in the pipeline. Audited with the IP.',
  })
  @ApiNoContentResponse({ description: 'Declined' })
  @ApiErrors(400, 403, 404, 409, 429)
  async decline(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Body() dto: DeclineDocumentsDto,
    @Ip() ip: string,
  ): Promise<void> {
    await this.link.decline(token, dto, ip);
  }
}
