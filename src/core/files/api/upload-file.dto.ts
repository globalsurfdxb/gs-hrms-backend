import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

export class UploadFileDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Employee whose private file this is. Defaults to the signed-in employee.',
  })
  @IsOptional()
  @IsUUID()
  ownerEmployeeId?: string;
}
