import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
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

  @ApiPropertyOptional({ example: '2027-01-15', description: 'YYYY-MM-DD' })
  @IsOptional()
  @IsCalendarDay({ message: 'closingDate must be a real date YYYY-MM-DD' })
  @IsISO8601({ strict: true }, { message: 'closingDate must be a real date' })
  closingDate?: string;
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
