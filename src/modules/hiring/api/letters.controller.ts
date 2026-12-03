import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { LettersService, type MultipartTemplate } from '../application/letters.service.js';
import { MAX_TEMPLATE_BYTES } from '../infrastructure/letter-file.converter.js';
import {
  LetterSlotQuery,
  PreviewLetterTemplateDto,
  SaveLetterSettingsDto,
  SaveLetterTemplateDto,
  UploadLetterTemplateDto,
} from './dto/letter.dto.js';
import {
  LetterPreviewResponse,
  LetterSettingsResponse,
  LetterTemplateResponse,
  LetterTemplatesOverviewResponse,
} from './dto/letter.response.js';

const FEATURE = PERMISSIONS.hiring.offers;
/** Decided 2026-12-03: the Q3 permission needs the frontend catalogue first, so Offers + full hiring access for now. */
const WHO =
  'Full hiring access (Super Admin, HR, Talent Acquisition Manager) — a Recruiter or Team Lead gets 403 ' +
  'hiring.full_access_required.';

@ApiTags('Hiring · Letter templates')
@ApiCookieAuth()
@Controller('hiring')
export class LettersController {
  constructor(private readonly letters: LettersService) {}

  @RequirePermission(FEATURE)
  @Get('letter-templates')
  @ApiOperation({
    summary: 'Offer-letter templates and settings, per location',
    description:
      `Needs Offers → View and ${WHO} Each location with its letter settings (per-company letters, signatory, ` +
      'legal entity, footer) and its template slots — the location’s own, then one per active company working there ' +
      '— with the newest version and which template a letter uses now (company → location → built-in, BR-HIR-029). ' +
      'Also the merge fields a template may use.',
  })
  @ApiOkResponse({ type: LetterTemplatesOverviewResponse })
  @ApiErrors(401, 403)
  overview(@CurrentUser() user: AuthUser) {
    return this.letters.overview(user);
  }

  @RequirePermission(FEATURE)
  @Get('letter-templates/current')
  @ApiOperation({
    summary: 'The template a slot uses, with its versions',
    description:
      `Needs Offers → View and ${WHO} The HTML in use for this location (or location and company): its own newest ` +
      'version, or what it falls back to. Lists fields the system cannot fill and the slot’s versions, newest first.',
  })
  @ApiOkResponse({ type: LetterTemplateResponse })
  @ApiErrors(400, 401, 403, 404)
  current(@Query() q: LetterSlotQuery, @CurrentUser() user: AuthUser) {
    return this.letters.template(q, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Put('letter-templates')
  @ApiOperation({
    summary: 'Save a template (typed or edited)',
    description:
      `Needs Offers → Edit and ${WHO} Saves the next version of the slot (BR-HIR-030). The HTML is sanitised — ` +
      'document tags, the letter’s layout classes and inline PNG/JPEG images only; scripts, styles, remote images and ' +
      'links other than http(s)/mailto are removed. Letters already prepared keep their text (BR-HIR-031). Fields the ' +
      'system cannot fill are listed in unknownFields — they would block sending.',
  })
  @ApiOkResponse({ type: LetterTemplateResponse })
  @ApiErrors(400, 401, 403, 404, 409, 413)
  save(@Body() dto: SaveLetterTemplateDto, @CurrentUser() user: AuthUser) {
    return this.letters.save(dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('letter-templates/upload')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_TEMPLATE_BYTES, files: 1, fields: 2, fieldSize: 100, fieldNameSize: 20, parts: 3 },
    }),
  )
  @ApiOperation({
    summary: 'Upload a template file',
    description:
      `Needs Offers → Edit and ${WHO} Multipart field \`file\`: Word (.docx), HTML or text, up to 5 MB, checked by ` +
      'its content. Converted on the server (Word formatting such as text boxes and headers is not carried over — see ' +
      '`notes`), sanitised and saved as the slot’s next version. The file itself is not kept. A PDF is refused: it ' +
      'cannot be filled in.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'locationId'],
      properties: {
        file: { type: 'string', format: 'binary' },
        locationId: { type: 'string', example: 'Dubai' },
        companyId: { type: 'string', format: 'uuid' },
      },
    },
  })
  @ApiOkResponse({ type: LetterTemplateResponse })
  @ApiErrors(400, 401, 403, 404, 409, 413)
  upload(
    @UploadedFile() file: MultipartTemplate | undefined,
    @Body() dto: UploadLetterTemplateDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.letters.upload(file, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Delete('letter-templates')
  @ApiOperation({
    summary: 'Back to the built-in letter',
    description:
      `Needs Offers → Edit and ${WHO} Adds a "reset" version so the slot falls back again (BR-HIR-029); the history ` +
      'is kept. 409 letter_template.not_custom when the slot already uses the built-in letter.',
  })
  @ApiOkResponse({ type: LetterTemplateResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  reset(@Query() q: LetterSlotQuery, @CurrentUser() user: AuthUser) {
    return this.letters.reset(q, user);
  }

  @RequirePermission(FEATURE)
  @Post('letter-templates/preview')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Preview a template with sample values',
    description:
      `Needs Offers → View and ${WHO} Fills the slot’s template — or the unsaved \`html\` sent — with fixed sample ` +
      'values, the location’s signatory and letterhead. `format: "html"` (default) returns a complete page; ' +
      '`format: "pdf"` returns the PDF (503 pdf.unavailable when the converter is not reachable). Nothing is saved.',
  })
  @ApiProduces('application/json', 'application/pdf')
  @ApiOkResponse({ type: LetterPreviewResponse, description: 'JSON page, or the PDF bytes for format=pdf' })
  @ApiErrors(400, 401, 403, 404, 413, 502, 503)
  async preview(@Body() dto: PreviewLetterTemplateDto, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const out = await this.letters.preview(dto, user);
    if (Buffer.isBuffer(out)) {
      sendPdf(res, out, 'Offer_letter_preview.pdf');
      return;
    }
    res.status(200).json(out);
  }

  @RequirePermission(FEATURE, 'edit')
  @Put('letter-settings/:locationId')
  @ApiOperation({
    summary: 'Save a location’s letter settings',
    description:
      `Needs Offers → Edit and ${WHO} Per-company letters (Q9), who signs (name and title), the parent company’s ` +
      'legal entity and the footer lines. Turning per-company letters off keeps the company templates (they are just ' +
      'not used). Send the updatedAt you read — a concurrent change is 409 letter_settings.changed.',
  })
  @ApiParam({ name: 'locationId', example: 'Dubai' })
  @ApiOkResponse({ type: LetterSettingsResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  saveSettings(
    @Param('locationId') locationId: string,
    @Body() dto: SaveLetterSettingsDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.letters.saveSettings(locationId, dto, user);
  }
}

/** PDF bytes, never cached, never sniffed. */
export function sendPdf(res: Response, pdf: Buffer, fileName: string) {
  res
    .status(200)
    .set({
      'Content-Type': 'application/pdf',
      'Content-Length': String(pdf.byteLength),
      'Content-Disposition': `attachment; filename="${fileName.replace(/[^\w.-]/g, '_')}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    })
    .send(pdf);
}
