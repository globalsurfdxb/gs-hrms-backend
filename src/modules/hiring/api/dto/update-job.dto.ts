import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsDateString,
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

/* BR-HIR-048 (Q14): change a job while DRAFT, OPEN or ON_HOLD. A field left out keeps its value. Title, company,
   department, location, positions, budget and hiring manager stay with the requisition; the recruiter has its own
   route (PUT …/recruiter), the status its actions. */
export class UpdateJobDto {
  @ApiProperty({ description: 'The updatedAt you read (409 job.changed otherwise)' })
  @IsDateString()
  updatedAt: string;

  @ApiPropertyOptional({
    example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a03',
    description: "A designation of the requisition's department; fixed once someone was hired on the job",
  })
  @IsOptional()
  @IsUUID()
  designationId?: string;

  @ApiPropertyOptional({ example: 'Design, deploy and support client networks.' })
  @IsOptional()
  @IsString()
  @Length(1, 5000)
  description?: string;

  @ApiPropertyOptional({
    example: ['Cisco', 'Fortinet', 'SD-WAN'],
    description: 'At least one; trimmed, de-duplicated',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  skills?: string[];

  @ApiPropertyOptional({ example: 2, minimum: 0, maximum: 50 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  expMin?: number;

  @ApiPropertyOptional({ example: 6, minimum: 0, maximum: 50, description: 'At least expMin' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  expMax?: number;

  @ApiPropertyOptional({ example: 'CCNA or higher' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  qualifications?: string;

  @ApiPropertyOptional({
    example: ['0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a05'],
    description: 'The whole panel; at least one. People added must be active employees.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  panelIds?: string[];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  referralEligible?: boolean;

  @ApiPropertyOptional({
    example: true,
    description: 'Show the job on the public careers page while it is open and before its closing date (BR-HIR-067).',
  })
  @IsOptional()
  @IsBoolean()
  listed?: boolean;

  @ApiPropertyOptional({ example: '2027-01-15', description: 'YYYY-MM-DD' })
  @IsOptional()
  @IsCalendarDay({ message: 'closingDate must be a real date YYYY-MM-DD' })
  @IsISO8601({ strict: true }, { message: 'closingDate must be a real date' })
  closingDate?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a20',
    description:
      'The candidate feedback form this job asks with (BR-HIR-059); null = none. A newly chosen form must not be ' +
      'archived; a job keeps an archived form it already had. Affects only interviews completed afterwards.',
  })
  @IsOptional()
  @IsUUID()
  candidateFeedbackFormId?: string | null;

  @ApiPropertyOptional({
    enum: ALL_FEEDBACK_ROUNDS,
    isArray: true,
    example: ['HR', 'FINAL'],
    description: 'The interview rounds that ask for feedback (D1); at least one while a form is set.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ALL_FEEDBACK_ROUNDS.length)
  @IsIn(ALL_FEEDBACK_ROUNDS, { each: true })
  candidateFeedbackRounds?: FeedbackRound[];
}

/* BR-HIR-051: reopening a job whose closing date has passed needs a new one (today or later in the location), or the
   job would close again within the hour. Optional otherwise; no body is the same as {}. */
export class ReopenJobDto {
  @ApiPropertyOptional({ example: '2027-02-15', description: 'YYYY-MM-DD; today or later in the job’s location' })
  @IsOptional()
  @IsCalendarDay({ message: 'closingDate must be a real date YYYY-MM-DD' })
  @IsISO8601({ strict: true }, { message: 'closingDate must be a real date' })
  closingDate?: string;
}
