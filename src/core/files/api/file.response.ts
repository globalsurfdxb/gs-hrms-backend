import { ApiProperty } from '@nestjs/swagger';
import type { StoredFile } from '../../../generated/prisma/client.js';

export class FileResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) ownerEmployeeId: string;
  @ApiProperty() fileName: string;
  @ApiProperty() contentType: string;
  @ApiProperty() sizeBytes: number;
  @ApiProperty({ format: 'date-time' }) uploadedAt: Date;

  static from(file: StoredFile): FileResponse {
    return {
      id: file.id,
      ownerEmployeeId: file.ownerEmployeeId,
      fileName: file.originalName,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      uploadedAt: file.createdAt,
    };
  }
}
