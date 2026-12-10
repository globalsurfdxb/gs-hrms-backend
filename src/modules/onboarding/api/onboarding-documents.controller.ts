import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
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
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser, HrmsRequest } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { MAX_FILE_BYTES, type MultipartUpload } from '../../../core/files/application/module-files.service.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { OnboardingDocumentsService } from '../application/onboarding-documents.service.js';
import { UsePreOfferDocumentDto } from './dto/onboarding.dto.js';
import { OnboardingDocumentSlotsResponse } from './dto/onboarding.response.js';

const FEATURE = PERMISSIONS.employee.onboarding;
const SLOT = {
  name: 'slot',
  example: 'passport-front',
  description:
    "A slot of the case's location list (documents.slots[].slot in the case): e.g. passport-front, passport-back, " +
    'emirates-id, aadhaar-front, offer-letter, passport-photo. Anything else is 404 document.not_found.',
};
const NEEDS =
  "A slot's `needs` adds Identity & bank (passport, Emirates ID, visa, labour card, driving licence, Aadhaar, PAN, " +
  'bank statement) or Salary (offer letter, employment contract, target incentive) — 403 ' +
  'onboarding.identity_bank_required / onboarding.salary_required.';

/* Onboarding documents (O3, spec onboarding-offboarding.md §3 / §9, decided 2026-12-08). The files are private: stored
   through core/files (Dropbox for now; a local folder in development), streamed through the API, audited. */
@ApiTags('Onboarding')
@ApiCookieAuth()
@Controller('onboarding/:id/documents')
export class OnboardingDocumentsController {
  constructor(private readonly documents: OnboardingDocumentsService) {}

  @RequirePermission(FEATURE, 'edit')
  @Post(':slot')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 0, fieldNameSize: 100, parts: 1 },
    }),
  )
  @ApiOperation({
    summary: 'Upload a document to a slot',
    description:
      'Needs Onboarding → Edit; a DRAFT or SENT_BACK case (409 onboarding.not_editable). ' +
      NEEDS +
      ' Multipart form field `file`: PDF, PNG, JPG, DOC or DOCX up to 10 MB (400 file.type_not_allowed, 413 ' +
      'file.too_large); photo slots take PNG or JPG only (400 onboarding.photo_type). One file per slot: 409 ' +
      'onboarding.document_exists when it is taken — remove it first. Does not change the case’s updatedAt, so it ' +
      'never conflicts with saving the wizard. Returns the slots and the required count (D10: a warning only — ' +
      'submit and approval are never refused for a missing document).',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam(SLOT)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } },
  })
  @ApiCreatedResponse({ type: OnboardingDocumentSlotsResponse })
  @ApiErrors(400, 401, 403, 404, 409, 413, 502, 503)
  upload(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('slot') slot: string,
    @UploadedFile() file: MultipartUpload | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
  ): Promise<OnboardingDocumentSlotsResponse> {
    return this.documents.upload(id, slot, file, user, req.ip);
  }

  @RequirePermission(FEATURE)
  @Get(':slot')
  @ApiOperation({
    summary: 'Download a document',
    description:
      'Needs Onboarding → View. ' +
      NEEDS +
      ' Any status, until a discarded case’s files are deleted. Streamed through the API as an attachment, never as ' +
      'a storage link; audited (file.downloaded). 404 document.not_found when the slot is empty.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam(SLOT)
  @ApiOkResponse({ description: 'File bytes', schema: { type: 'string', format: 'binary' } })
  @ApiErrors(400, 401, 403, 404, 502, 503)
  async download(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('slot') slot: string,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
    @Res() res: Response,
  ): Promise<void> {
    const { file, bytes } = await this.documents.download(id, slot, user, req.ip);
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

  @RequirePermission(FEATURE, 'edit')
  @Post(':slot/pre-offer')
  @ApiOperation({
    summary: 'Use a pre-offer document for a slot',
    description:
      'Needs Onboarding → Edit; a DRAFT or SENT_BACK case started from an offer (409 onboarding.not_editable). ' +
      NEEDS +
      ' Seeing the pre-offer file needs the same for its item (passport, visa, PAN, Aadhaar: Identity & bank → View; ' +
      'payslips: Salary → View). Puts a file the candidate sent before the offer letter, and HR verified, into an ' +
      'empty slot (hiring step 5a-ii, Q19) — linked, not copied: removing it from the slot or discarding the case ' +
      'only unlinks it. 404 pre_offer_file.not_found for any file that is not a verified pre-offer file of this ' +
      "case's offer; 409 onboarding.document_exists when the slot is taken, onboarding.pre_offer_used when the file " +
      'is in another slot; 400 onboarding.photo_type for a photo slot, onboarding.pre_offer_slot when the slot is ' +
      'not guarded by the permission the item needs (a passport only into an Identity & bank slot, payslips only into ' +
      'a Salary slot). On a sent-back case the file becomes the ' +
      'employee’s. Returns the slots, the required count and the pre-offer documents.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam(SLOT)
  @ApiCreatedResponse({ type: OnboardingDocumentSlotsResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  usePreOffer(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('slot') slot: string,
    @Body() dto: UsePreOfferDocumentDto,
    @CurrentUser() user: AuthUser,
  ): Promise<OnboardingDocumentSlotsResponse> {
    return this.documents.usePreOffer(id, slot, dto.fileId, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Delete(':slot')
  @ApiOperation({
    summary: 'Remove a document',
    description:
      'Needs Onboarding → Edit; a DRAFT or SENT_BACK case (409 onboarding.not_editable). ' +
      NEEDS +
      ' The file and its stored bytes are deleted; audited — except a pre-offer file used for the slot, which is only ' +
      'unlinked (hiring keeps it, D10). 404 document.not_found when the slot is empty. Returns ' +
      'the slots and the required count.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam(SLOT)
  @ApiOkResponse({ type: OnboardingDocumentSlotsResponse })
  @ApiErrors(400, 401, 403, 404, 409, 502, 503)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('slot') slot: string,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
  ): Promise<OnboardingDocumentSlotsResponse> {
    return this.documents.remove(id, slot, user, req.ip);
  }
}
