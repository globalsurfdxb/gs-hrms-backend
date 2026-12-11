import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { FORM_LIMITS as L, QUESTION_TYPES, type QuestionType } from '../../domain/candidate-feedback-form.js';

/* Candidate feedback forms (BR-HIR-057, D12). The DTO checks counts and lengths; the domain (`checkForm`) checks what
   needs the whole form — distinct choices, picks only on multiple choice, min ≤ max ≤ choices — after trimming. */

export class FeedbackQuestionDto {
  @ApiProperty({ example: 'How clear was the information you got before the interview?', minLength: 3, maxLength: 200 })
  @IsString()
  @MinLength(L.questionMin)
  @MaxLength(L.questionMax)
  text: string;

  @ApiProperty({ enum: QUESTION_TYPES, example: 'SINGLE_CHOICE', description: 'Radio buttons or checkboxes' })
  @IsIn(QUESTION_TYPES)
  type: QuestionType;

  @ApiProperty({ example: true })
  @IsBoolean()
  required: boolean;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: null,
    description: 'MULTI_CHOICE only: at least this many picks (1 … the number of choices)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(L.choicesMax)
  minPicks?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: null,
    description: 'MULTI_CHOICE only: at most this many picks (≥ minPicks, ≤ the number of choices)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(L.choicesMax)
  maxPicks?: number | null;

  @ApiProperty({
    type: [String],
    example: ['Very clear', 'Clear enough', 'Unclear'],
    minItems: 2,
    maxItems: 10,
    description: 'In the order shown; 1–100 characters each, no two the same (ignoring case)',
  })
  @IsArray()
  @ArrayMinSize(L.choicesMin)
  @ArrayMaxSize(L.choicesMax)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(L.choiceMax, { each: true })
  choices: string[];
}

export class SaveFeedbackFormDto {
  @ApiProperty({ example: 'Interview experience', minLength: 3, maxLength: 80, description: 'Unique ignoring case' })
  @IsString()
  @MinLength(L.nameMin)
  @MaxLength(L.nameMax)
  name: string;

  @ApiProperty({
    example: 'Final remarks',
    minLength: 3,
    maxLength: 100,
    description: 'The label of the optional free-text box that always ends the form',
  })
  @IsString()
  @MinLength(L.remarksLabelMin)
  @MaxLength(L.remarksLabelMax)
  remarksLabel: string;

  @ApiProperty({ type: [FeedbackQuestionDto], minItems: 1, maxItems: 15, description: 'In the order asked' })
  @IsArray()
  @ArrayMinSize(L.questionsMin)
  @ArrayMaxSize(L.questionsMax)
  @ValidateNested({ each: true })
  @Type(() => FeedbackQuestionDto)
  questions: FeedbackQuestionDto[];
}

export class CreateFeedbackFormDto extends SaveFeedbackFormDto {
  @ApiPropertyOptional({
    example: false,
    description: 'Make it the default form (the previous default stops being one)',
  })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateFeedbackFormDto extends SaveFeedbackFormDto {
  @ApiProperty({
    example: '2026-12-11T10:15:00.000Z',
    description: 'The updatedAt you read — a change by someone else since then is a 409',
  })
  @IsDateString()
  updatedAt: string;
}

/** Default, archive, restore and delete act on what the caller saw. */
export class FeedbackFormActionDto {
  @ApiProperty({ example: '2026-12-11T10:15:00.000Z', description: 'The updatedAt you read' })
  @IsDateString()
  updatedAt: string;
}
