import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CANDIDATE_SOURCES } from '../../domain/candidate.rules.js';
import { AMOUNT } from './create-requisition.dto.js';
import { CV_NAME } from './create-candidate.dto.js';

/* BR-HIR-047 (Q17): correct a candidate. A field left out keeps its value; null clears an optional one. Location and
   currency (the salaries are in it), consent, tags (PUT …/tags) and notes (append-only) are not changed here. */
export class UpdateCandidateDto {
  @ApiProperty({ description: 'The updatedAt you read (409 candidate.changed otherwise)' })
  @IsDateString()
  updatedAt: string;

  @ApiPropertyOptional({ example: 'Priya Nair' })
  @IsOptional()
  @IsString()
  @Length(2, 120)
  name?: string;

  @ApiPropertyOptional({ example: 'priya.nair@example.com', description: 'Stored lower-case; one candidate per email' })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @ApiPropertyOptional({ example: '+971 50 123 4567', description: 'With the country code; at least 7 digits' })
  @IsOptional()
  @IsString()
  @Length(7, 30)
  phone?: string;

  @ApiPropertyOptional({ example: 'Dubai', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  currentCity?: string | null;

  @ApiPropertyOptional({ example: 'Emirates Networks LLC', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  currentCompany?: string | null;

  @ApiPropertyOptional({ example: 'Network Engineer', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  currentTitle?: string | null;

  @ApiPropertyOptional({ example: 5, minimum: 0, maximum: 60, description: 'Total years; one decimal' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(60)
  experienceYears?: number;

  @ApiPropertyOptional({ example: 30, minimum: 0, maximum: 365 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  noticeDays?: number;

  @ApiPropertyOptional({
    example: '9500',
    nullable: true,
    description: 'UAE per month, India per year; needs salary access (403 otherwise); null clears it',
  })
  @IsOptional()
  @Matches(AMOUNT, { message: 'currentSalary must be an amount like 9000 or 9000.50' })
  currentSalary?: string | null;

  @ApiPropertyOptional({
    example: '12000',
    nullable: true,
    description: 'UAE per month, India per year; needs salary access (403 otherwise); null clears it',
  })
  @IsOptional()
  @Matches(AMOUNT, { message: 'expectedSalary must be an amount like 11000 or 11000.50' })
  expectedSalary?: string | null;

  @ApiPropertyOptional({ example: 'Employment visa (transferable)', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  visaStatus?: string | null;

  @ApiPropertyOptional({ enum: CANDIDATE_SOURCES, example: 'EMPLOYEE_REFERRAL' })
  @IsOptional()
  @IsIn(CANDIDATE_SOURCES)
  source?: (typeof CANDIDATE_SOURCES)[number];

  @ApiPropertyOptional({
    example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a04',
    nullable: true,
    description: 'Active employee; required when the source is EMPLOYEE_REFERRAL, dropped for other sources',
  })
  @IsOptional()
  @IsUUID()
  referrerId?: string | null;

  @ApiPropertyOptional({
    example: 'TalentHub',
    nullable: true,
    description: 'Required when the source is AGENCY, dropped for other sources',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  agency?: string | null;

  @ApiPropertyOptional({ example: 'Priya_Nair_CV_2026.pdf', nullable: true, description: 'File name only' })
  @IsOptional()
  @Matches(CV_NAME, { message: 'cvName must be a file name ending in .pdf, .doc or .docx' })
  cvName?: string | null;

  @ApiPropertyOptional({ example: 'linkedin.com/in/priya-nair', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  links?: string | null;
}
