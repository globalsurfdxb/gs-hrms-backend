import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { IsCalendarDay } from '../../../../shared/time/is-calendar-day.decorator.js';
import { WAIVE_REASON_MAX } from '../../domain/document.rules.js';

/* Pre-offer documents (hiring step 5a-i, BR-HIR-024/025). The checklist, status and who acted are set by the server. */

export class RequestDocumentsDto {
  @ApiPropertyOptional({
    example: '2026-12-08',
    description: '"Send by" date, YYYY-MM-DD, today or later in the location’s timezone. Default: five days ahead',
  })
  @IsOptional()
  @IsCalendarDay({ message: 'dueDate must be a real date YYYY-MM-DD' })
  dueDate?: string;
}

export class WaiveDocumentsDto {
  @ApiProperty({ example: 'Internal move — documents already on the employee file', maxLength: WAIVE_REASON_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(WAIVE_REASON_MAX)
  reason: string;
}
