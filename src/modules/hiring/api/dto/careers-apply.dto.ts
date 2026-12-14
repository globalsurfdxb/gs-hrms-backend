import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';
import { CAREERS_CONSENT_VERSION } from '../../domain/careers-apply.js';

/* The careers page's apply form (BR-HIR-068), sent as multipart/form-data with the CV in `file` — so every field
   arrives as text; numbers are converted here. The rest is checked and cleaned by `checkApplication`. Nothing here
   decides anything about the HRMS: the job comes from the URL, the source from ?src=, the consent time from the
   server. */
export class ApplyDto {
  @ApiProperty({ example: 'Priya Nair', minLength: 2, maxLength: 120 })
  @IsString()
  @Length(2, 120)
  name: string;

  @ApiProperty({ example: 'priya.nair@example.com', maxLength: 254 })
  @IsEmail()
  @MaxLength(254)
  email: string;

  @ApiProperty({ example: '+971 50 123 4567', description: 'With the country code; 7–15 digits' })
  @IsString()
  @Length(7, 30)
  phone: string;

  @ApiPropertyOptional({ example: 'Dubai', maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  currentCity?: string;

  @ApiProperty({ example: 4.5, minimum: 0, maximum: 60, description: 'Total years; one decimal' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(60)
  experienceYears: number;

  @ApiProperty({ example: 30, minimum: 0, maximum: 365, description: 'Notice period in days' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  noticeDays: number;

  @ApiPropertyOptional({ example: 'I have five years of SD-WAN work.', maxLength: 1000, description: 'Plain text' })
  @IsOptional()
  @IsString()
  @MaxLength(1200) // line breaks are normalised before the 1,000-character rule
  message?: string;

  @ApiProperty({ example: 'true', enum: ['true'], description: 'Agrees to the privacy notice' })
  @IsIn(['true', 'false'])
  consent: string;

  @ApiProperty({
    example: CAREERS_CONSENT_VERSION,
    description:
      'The version of the privacy notice the form showed; not the current one = 400 careers.consent_outdated',
  })
  @IsString()
  @MaxLength(40)
  consentVersion: string;
}

export class ApplyQuery {
  @ApiPropertyOptional({
    example: 'naukri',
    description: 'The board the apply link came from (linkedin, naukri, bayt, indeed); anything else = careers page',
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  src?: string;
}
