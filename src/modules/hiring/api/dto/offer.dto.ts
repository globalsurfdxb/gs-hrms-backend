import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  LINE_LABEL_MAX,
  OFFER_LINES_MAX,
  OFFER_STATUSES,
  PROBATION_MONTHS,
  REASON_MAX,
} from '../../domain/offer.rules.js';
import { MAX_HTML_LENGTH } from '../../../../shared/security/html-sanitizer.js';
import { AMOUNT } from './create-requisition.dto.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const NOTE_MAX = 1000;

/* Offers (hiring step 5, BR-HIR-011…013, 027, 028). Company, location, currency, total, status and the letter are set by
   the server — never sent by the client. */

export class OfferLineDto {
  @ApiProperty({ example: 'Basic', maxLength: LINE_LABEL_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(LINE_LABEL_MAX)
  label: string;

  @ApiProperty({
    example: '9000',
    description: 'Decimal string, up to 2 decimals. UAE per month, India per year (CTC)',
  })
  @Matches(AMOUNT, { message: 'amount must be an amount like 9000 or 9000.50' })
  amount: string;
}

export class CreateOfferDto {
  @ApiProperty({
    type: [OfferLineDto],
    description:
      'Salary lines in order; the first is Basic and must be above zero. UAE defaults: Basic, Housing, Transport, ' +
      'Other allowances (per month). India: Basic, House Rent Allowance, Special Allowance, Other Allowance (per year)',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(OFFER_LINES_MAX)
  @ValidateNested({ each: true })
  @Type(() => OfferLineDto)
  lines: OfferLineDto[];

  @ApiProperty({ example: '2027-01-04', description: 'YYYY-MM-DD, not in the past in the location’s timezone' })
  @Matches(DAY, { message: 'joiningDate must be YYYY-MM-DD' })
  joiningDate: string;

  @ApiProperty({ enum: PROBATION_MONTHS, example: 6, description: 'Months; 0 = no probation' })
  @IsIn(PROBATION_MONTHS)
  probationMonths: (typeof PROBATION_MONTHS)[number];

  @ApiProperty({ example: '2026-12-10', description: 'YYYY-MM-DD, on or before the joining date' })
  @Matches(DAY, { message: 'expiryDate must be YYYY-MM-DD' })
  expiryDate: string;
}

export class PrepareOfferLetterDto {
  @ApiPropertyOptional({
    description:
      'The company the letter is issued by — an active company of the offer’s location (Dubai has one per company). ' +
      'Default: the offer’s company (the job’s)',
  })
  @IsOptional()
  @IsUUID()
  companyId?: string;

  @ApiPropertyOptional({
    description:
      'HR’s own wording of the prepared letter for this candidate (step 6a): the merged letter with changes. ' +
      'Sanitised by the server; needs a prepared letter and cannot be sent with companyId (changing the company ' +
      'prepares the letter again). Leave it out to prepare the letter from the template.',
    maxLength: MAX_HTML_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_HTML_LENGTH)
  html?: string;
}

export const OFFER_DECISIONS = ['ACCEPTED', 'DECLINED'] as const;

export class RecordOfferResponseDto {
  @ApiProperty({ enum: OFFER_DECISIONS, example: 'ACCEPTED' })
  @IsIn(OFFER_DECISIONS)
  decision: (typeof OFFER_DECISIONS)[number];

  @ApiPropertyOptional({ example: 'Accepted a counter-offer', maxLength: REASON_MAX, description: 'Why they declined' })
  @IsOptional()
  @IsString()
  @MaxLength(REASON_MAX)
  reason?: string;

  @ApiPropertyOptional({
    example: 'Confirmed by phone on 3 Dec, email to follow',
    maxLength: NOTE_MAX,
    description: 'Optional evidence of how the answer came (Q6)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(NOTE_MAX)
  note?: string;
}

export class ExtendOfferDto {
  @ApiProperty({
    example: '2026-12-20',
    description:
      'The new last day to answer, YYYY-MM-DD: today or later in the location’s timezone, after the current expiry ' +
      'date, on or before the joining date',
  })
  @Matches(DAY, { message: 'expiryDate must be YYYY-MM-DD' })
  expiryDate: string;

  @ApiPropertyOptional({
    example: true,
    description:
      'Needed when the letter was edited by hand (`letterEdited`): true = prepare it again from the template, ' +
      'replacing those edits. Left out or false on an edited letter = 409 offer.letter_edited.',
  })
  @IsOptional()
  @IsBoolean()
  replaceEditedLetter?: boolean;
}

export class WithdrawAcceptanceDto {
  @ApiProperty({ example: 'Took another offer', maxLength: REASON_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(REASON_MAX)
  reason: string;
}

export class ListOffersQuery {
  @ApiPropertyOptional({ enum: OFFER_STATUSES })
  @IsOptional()
  @IsIn(OFFER_STATUSES)
  status?: (typeof OFFER_STATUSES)[number];

  @ApiPropertyOptional({ example: 'Dubai' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  locationId?: string;

  @ApiPropertyOptional({ description: 'One job’s offers' })
  @IsOptional()
  @IsUUID()
  jobId?: string;

  @ApiPropertyOptional({ description: 'One application’s offer (candidate page)' })
  @IsOptional()
  @IsUUID()
  applicationId?: string;

  @ApiPropertyOptional({ example: 'Priya', description: 'Candidate name or offer code' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 50, default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class OfferSummaryQuery {
  @ApiPropertyOptional({ example: 'Dubai' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  locationId?: string;
}
