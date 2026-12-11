import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO8601, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { IsCalendarDay } from '../../../../shared/time/is-calendar-day.decorator.js';

/* Candidate feedback results (Q28 B5, BR-HIR-066): the filters of the summary and the CSV. Every filter is optional;
   all of them narrow within what the caller may see. */
export class CandidateFeedbackResultsQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'One job' })
  @IsOptional()
  @IsUUID()
  jobId?: string;

  @ApiPropertyOptional({ example: 'Dubai', description: "The job's location" })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  locationId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only the jobs this recruiter recruits for' })
  @IsOptional()
  @IsUUID()
  recruiterId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'One candidate feedback form (every version of it)' })
  @IsOptional()
  @IsUUID()
  formId?: string;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: "Interviews on or after this day (YYYY-MM-DD, the interview location's calendar)",
  })
  @IsOptional()
  @IsCalendarDay({ message: 'from must be a real date YYYY-MM-DD' })
  @IsISO8601({ strict: true }, { message: 'from must be a real date' })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: "Interviews on or before this day (YYYY-MM-DD, the interview location's calendar)",
  })
  @IsOptional()
  @IsCalendarDay({ message: 'to must be a real date YYYY-MM-DD' })
  @IsISO8601({ strict: true }, { message: 'to must be a real date' })
  to?: string;
}
