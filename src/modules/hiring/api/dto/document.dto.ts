import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { IsCalendarDay } from '../../../../shared/time/is-calendar-day.decorator.js';
import { REVIEW_NOTE_MAX } from '../../domain/document-review.js';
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

/** Sending an item or the referral back (step 5a-ii PR 2, BR-HIR-024): the note is shown to the candidate. */
export class ReviewNoteDto {
  @ApiProperty({ example: 'The photo page is cut off — please upload a full scan', maxLength: REVIEW_NOTE_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(REVIEW_NOTE_MAX)
  note: string;
}
