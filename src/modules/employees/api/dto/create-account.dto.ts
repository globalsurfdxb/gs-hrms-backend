import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { IsCalendarDay } from '../../../../shared/time/is-calendar-day.decorator.js';
import { EMPLOYMENT_TYPES } from './update-employment.dto.js';

/** "" from an empty select means "none". */
const BlankIsNull = () =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' && value.trim() === '' ? null : value));

/* POST /api/accounts — a new person who signs in with a password until Microsoft sign-in (BR-EMP-012). Only what an
   account needs; the rest of the record (profile, identity, bank, salary) is filled in on the employee pages later. */
export class CreateAccountDto {
  @ApiProperty({ example: 'Sam Example', description: 'Full name as per passport' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  fullName: string;

  @ApiProperty({ example: 'sam.example@example.com', description: 'Work email — they sign in with it. Unique.' })
  @IsEmail()
  @MaxLength(200)
  email: string;

  @ApiProperty({ format: 'uuid', description: 'From GET /api/iam/roles. At most your own access (BR-AUTH-004)' })
  @IsUUID()
  roleId: string;

  @ApiProperty({ example: 'Dubai', description: 'Work location id (GET /api/org/locations)' })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  locationId: string;

  @ApiProperty({ format: 'uuid', description: 'Organization (GET /api/org/companies); operates in the location' })
  @IsUUID()
  companyId: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'Belongs to the organization and the location' })
  @BlankIsNull()
  @IsOptional()
  @IsUUID()
  departmentId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'Belongs to the department' })
  @BlankIsNull()
  @IsOptional()
  @IsUUID()
  designationId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'An active employee' })
  @BlankIsNull()
  @IsOptional()
  @IsUUID()
  reportingManagerId?: string | null;

  @ApiPropertyOptional({ enum: EMPLOYMENT_TYPES, default: 'PERMANENT' })
  @IsOptional()
  @IsIn(EMPLOYMENT_TYPES)
  employmentType?: (typeof EMPLOYMENT_TYPES)[number];

  @ApiPropertyOptional({ example: '2026-12-22', description: 'Calendar day; default today in the work location' })
  @IsOptional()
  @IsCalendarDay({ message: 'dateOfJoining must be a real date YYYY-MM-DD' })
  dateOfJoining?: string;

  @ApiPropertyOptional({
    example: 'correct horse battery staple',
    description:
      '12–128 characters, not the email (BR-AUTH-001). Leave it out to have the server make one: returned once as ' +
      '`generatedPassword` — share it with the person privately.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  password?: string;
}
