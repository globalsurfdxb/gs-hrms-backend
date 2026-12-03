import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsISO8601, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { MAX_HTML_LENGTH } from '../../../../shared/security/html-sanitizer.js';

/* Requests for offer-letter templates and letter settings (step 6a). HTML is sanitised by the server — never trusted. */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Which template slot: a location, or a location and company (only used when the location keeps letters per company). */
export class LetterSlotQuery {
  @ApiProperty({ example: 'Dubai', description: 'Location id' })
  @IsString()
  @MaxLength(40)
  locationId: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'The company, for a per-company template' })
  @IsOptional()
  @IsUUID()
  companyId?: string;
}

export class SaveLetterTemplateDto extends LetterSlotQuery {
  @ApiProperty({
    example: '<p>Dear {{candidate.firstName}},</p><p>We are delighted to offer you…</p>',
    description:
      'Template body with {{fields}}. Sanitised: document tags only, layout classes, inline PNG/JPEG images; ' +
      `at most ${MAX_HTML_LENGTH.toLocaleString('en-US')} characters`,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_HTML_LENGTH)
  html: string;
}

/** Multipart fields that come with an uploaded template file (`file`). */
export class UploadLetterTemplateDto extends LetterSlotQuery {}

export const PREVIEW_FORMATS = ['html', 'pdf'] as const;

export class PreviewLetterTemplateDto extends LetterSlotQuery {
  @ApiPropertyOptional({
    description: 'An unsaved template to preview; default the slot’s template in use',
    maxLength: MAX_HTML_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_HTML_LENGTH)
  html?: string;

  @ApiPropertyOptional({ enum: PREVIEW_FORMATS, default: 'html' })
  @IsOptional()
  @IsIn(PREVIEW_FORMATS)
  format?: (typeof PREVIEW_FORMATS)[number];
}

export class SaveLetterSettingsDto {
  @ApiProperty({ example: true, description: 'Use each company’s own template in this location (Q9)' })
  @IsBoolean()
  perCompany: boolean;

  @ApiProperty({ example: 'Muneer', maxLength: 100 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  signatoryName: string;

  @ApiProperty({ example: 'General Manager', maxLength: 100 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  signatoryTitle: string;

  @ApiProperty({ example: 'Global Surf IT LLC', description: 'The parent company’s registered name here' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  legalEntity: string;

  @ApiProperty({
    example: 'Global Surf IT LLC\nOffice 101, Dubai Internet City',
    description: 'Footer lines (plain text, one per line); empty = the issuing company’s name',
    maxLength: 600,
  })
  @IsString()
  @MaxLength(600)
  footer: string;

  @ApiPropertyOptional({ description: 'The settings’ updatedAt as read — a concurrent change is a 409' })
  @IsOptional()
  @IsISO8601()
  updatedAt?: string;
}
