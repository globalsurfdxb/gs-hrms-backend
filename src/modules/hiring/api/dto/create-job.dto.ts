import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IsCalendarDay } from '../../../../shared/time/is-calendar-day.decorator.js';
import { ALL_FEEDBACK_ROUNDS, type FeedbackRound } from '../../domain/candidate-feedback-form.js';

/* Title, company, department, location, positions, budget and hiring manager come from the requisition.
   Code, status history and filled count are set by the server. */
export class CreateJobDto {
  @ApiPropertyOptional({
    example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a03',
    description: "A designation of the requisition's department; defaults to the requisition's designation",
  })
  @IsOptional()
  @IsUUID()
  designationId?: string;

  @ApiProperty({ example: 'Design, deploy and support client networks.\nOwn incident response for managed customers.' })
  @IsString()
  @Length(1, 5000)
  description: string;

  @ApiProperty({ example: ['Cisco', 'Fortinet', 'SD-WAN'], description: 'At least one; trimmed and de-duplicated' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  skills: string[];

  @ApiProperty({ example: 2, minimum: 0, maximum: 50 })
  @IsInt()
  @Min(0)
  @Max(50)
  expMin: number;

  @ApiProperty({ example: 6, minimum: 0, maximum: 50, description: 'At least expMin' })
  @IsInt()
  @Min(0)
  @Max(50)
  expMax: number;

  @ApiPropertyOptional({ example: 'CCNA or higher' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  qualifications?: string;

  @ApiProperty({ example: ['0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a05'], description: 'Active employees; at least one' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  panelIds: string[];

  @ApiPropertyOptional({
    example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a06',
    description:
      'Who runs this job (BR-HIR-021). Leave it out when the job is handed to the Talent Acquisition Manager ' +
      '(GET /hiring/recruiters → handsOver); otherwise required — from the Talent Acquisition team once there is one, ' +
      'else any active employee.',
  })
  @IsOptional()
  @IsUUID()
  recruiterId?: string;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  referralEligible?: boolean;

  @ApiPropertyOptional({
    example: true,
    default: true,
    description:
      'Show the job on the public careers page while it is open and before its closing date (BR-HIR-067). Left out = shown.',
  })
  @IsOptional()
  @IsBoolean()
  listed?: boolean;

  @ApiProperty({ example: '2026-12-15', description: 'YYYY-MM-DD' })
  @IsCalendarDay({ message: 'closingDate must be a real date YYYY-MM-DD' })
  @IsISO8601({ strict: true }, { message: 'closingDate must be a real date' })
  closingDate: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a20',
    description:
      'The candidate feedback form this job asks with after an interview (BR-HIR-059; GET /hiring/candidate-feedback/forms/options). ' +
      'Left out = the default form (none when there is no default); null = no feedback for this job. Not an archived form.',
  })
  @IsOptional()
  @IsUUID()
  candidateFeedbackFormId?: string | null;

  @ApiPropertyOptional({
    enum: ALL_FEEDBACK_ROUNDS,
    isArray: true,
    example: ['HR', 'FINAL'],
    description:
      'The interview rounds that ask for feedback (D1); at least one while a form is set. Left out = every round.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ALL_FEEDBACK_ROUNDS.length)
  @IsIn(ALL_FEEDBACK_ROUNDS, { each: true })
  candidateFeedbackRounds?: FeedbackRound[];

  @ApiPropertyOptional({ example: true, description: 'true = OPEN now; false/omitted = DRAFT' })
  @IsOptional()
  @IsBoolean()
  publish?: boolean;
}
