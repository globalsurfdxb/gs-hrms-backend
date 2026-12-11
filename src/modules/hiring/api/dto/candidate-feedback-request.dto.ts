import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { FORM_LIMITS } from '../../domain/candidate-feedback-form.js';
import { REMARKS_MAX } from '../../domain/candidate-feedback-request.js';

/* Candidate feedback requests (Q28 B3). The candidate's link token travels in the X-Feedback-Token header, never in the
   body or the URL of the API call (request logs record URLs). */

/** HR's list: any of the filters, all within the caller's jobs (BR-HIR-022). */
export class ListFeedbackRequestsQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() candidateId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() applicationId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() interviewId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() jobId?: string;
}

export class FeedbackAnswerDto {
  @ApiProperty({ format: 'uuid', example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a21' })
  @IsUUID()
  questionId: string;

  @ApiProperty({
    type: [String],
    example: ['0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a22'],
    description: 'The picked choices: one for a single choice, within min / max for a multiple choice',
  })
  @IsArray()
  @ArrayMaxSize(FORM_LIMITS.choicesMax)
  @IsUUID('all', { each: true })
  choiceIds: string[];
}

/** BR-HIR-062: the candidate's answers, once. */
export class SubmitFeedbackDto {
  @ApiProperty({
    type: [FeedbackAnswerDto],
    description: 'One entry per answered question; optional ones may be left out',
  })
  @IsArray()
  @ArrayMaxSize(FORM_LIMITS.questionsMax)
  @ValidateNested({ each: true })
  @Type(() => FeedbackAnswerDto)
  answers: FeedbackAnswerDto[];

  @ApiPropertyOptional({
    example: 'The panel was friendly and on time.',
    maxLength: REMARKS_MAX,
    nullable: true,
    description: 'Plain text; line breaks kept, other control characters removed',
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(REMARKS_MAX)
  remarks?: string | null;
}
