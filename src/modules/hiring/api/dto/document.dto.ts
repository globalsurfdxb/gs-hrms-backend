import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { WAIVE_REASON_MAX } from '../../domain/document.rules.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/* Pre-offer documents (hiring step 5a-i, BR-HIR-024/025). The checklist, status and who acted are set by the server. */

export class RequestDocumentsDto {
  @ApiPropertyOptional({
    example: '2026-12-08',
    description: '"Send by" date, YYYY-MM-DD, today or later in the location’s timezone. Default: five days ahead',
  })
  @IsOptional()
  @Matches(DAY, { message: 'dueDate must be YYYY-MM-DD' })
  dueDate?: string;
}

export class WaiveDocumentsDto {
  @ApiProperty({ example: 'Internal move — documents already on the employee file', maxLength: WAIVE_REASON_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(WAIVE_REASON_MAX)
  reason: string;
}
