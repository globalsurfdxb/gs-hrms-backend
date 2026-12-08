import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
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
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser, HrmsRequest } from '../../auth/auth-user.js';
import { CurrentUser } from '../../auth/current-user.decorator.js';
import { ApiErrors } from '../../http/api-docs.js';
import { SignedIn } from '../../iam/access.decorators.js';
import { MAX_FILE_BYTES, type MultipartUpload } from '../application/file-rules.js';
import { FilesService } from '../application/files.service.js';
import { FileResponse } from './file.response.js';
import { UploadFileDto } from './upload-file.dto.js';

@ApiTags('Files')
@ApiCookieAuth()
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @SignedIn()
  @Get()
  @ApiOperation({
    summary: 'List an employee’s files',
    description:
      'Any signed-in user: their own files, or (ownerEmployeeId) those of an employee in their view scope; 404 ' +
      'outside it. Newest first. Employee files only: documents that belong to a module (an onboarding case) are ' +
      'served by that module.',
  })
  @ApiQuery({ name: 'ownerEmployeeId', required: false, format: 'uuid' })
  @ApiOkResponse({ type: FileResponse, isArray: true })
  @ApiErrors(401, 404)
  async list(
    @CurrentUser() user: AuthUser,
    @Query('ownerEmployeeId', new ParseUUIDPipe({ optional: true })) ownerEmployeeId?: string,
  ): Promise<FileResponse[]> {
    return (await this.files.list(user, ownerEmployeeId)).map((file) => FileResponse.from(file));
  }

  @SignedIn()
  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 1, fieldSize: 128, fieldNameSize: 100, parts: 2 },
    }),
  )
  @ApiOperation({
    summary: 'Upload a private employee file',
    description:
      'Any signed-in user, for themselves (omit ownerEmployeeId) or for an employee in their edit scope (404 ' +
      'outside it). Multipart form field `file`: PDF, PNG, JPG, DOC or DOCX up to 10 MB; the extension, type and ' +
      'first bytes must agree. Stored privately (Dropbox; a local folder in development); audited.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        ownerEmployeeId: { type: 'string', format: 'uuid' },
      },
    },
  })
  @ApiCreatedResponse({ type: FileResponse })
  @ApiErrors(400, 401, 404, 413, 502, 503)
  async upload(
    @UploadedFile() file: MultipartUpload | undefined,
    @Body() dto: UploadFileDto,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
  ): Promise<FileResponse> {
    return FileResponse.from(await this.files.upload(file, dto.ownerEmployeeId, user, req.ip));
  }

  @SignedIn()
  @Get(':id/download')
  @ApiOperation({
    summary: 'Download a file',
    description:
      'Any signed-in user, for a file of an employee in their view scope (404 otherwise). Streamed through the API ' +
      'as an attachment, never as a storage link; audited.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ description: 'File bytes', schema: { type: 'string', format: 'binary' } })
  @ApiErrors(401, 404, 502, 503)
  async download(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
    @Res() res: Response,
  ): Promise<void> {
    const { file, bytes } = await this.files.download(id, user, req.ip);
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

  @SignedIn()
  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Delete a file',
    description: 'Any signed-in user, for a file of an employee in their edit scope (404 otherwise). Audited.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse()
  @ApiErrors(401, 404, 502, 503)
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
  ): Promise<void> {
    await this.files.delete(id, user, req.ip);
  }
}
