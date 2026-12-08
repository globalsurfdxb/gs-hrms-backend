import { ApiProperty } from '@nestjs/swagger';
import type { StoredFile } from '../../../generated/prisma/client.js';

export class FileResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) ownerEmployeeId: string;
  @ApiProperty({ example: 'Passport.pdf' }) fileName: string;
  @ApiProperty({ example: 'application/pdf' }) contentType: string;
  @ApiProperty({ example: 182044 }) sizeBytes: number;
  @ApiProperty({ format: 'date-time' }) uploadedAt: Date;

  /** For files served by `/api/files`, which always have an owner. */
  static from(file: StoredFile): FileResponse {
    return {
      id: file.id,
      ownerEmployeeId: file.ownerEmployeeId!,
      fileName: file.originalName,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      uploadedAt: file.createdAt,
    };
  }
}
