import { ApiProperty, ApiPropertyOptional, OmitType, PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, ValidateNested } from 'class-validator';
import { IsCalendarDay } from '../../../../shared/time/is-calendar-day.decorator.js';
import { JOINER_BANK, JOINER_IDENTITY } from '../../domain/joining-form.js';
import {
  OnboardingBankDto,
  OnboardingEducationDto,
  OnboardingEmergencyDto,
  OnboardingExperienceRowDto,
  OnboardingFamilyDto,
  OnboardingIdentityDto,
  OnboardingPersonalDto,
} from './onboarding.dto.js';

/* The joining form (O2). HR makes the link; the joiner saves and submits their own details. Saves are lenient like the
   wizard's (types and lengths) — the joiner's required fields are checked at submit (BR-ONB-022). The joiner's
   sections are the wizard's, narrowed to the fields the joiner fills in (the name comes from the case; employment,
   visa, labour card, PF member id and salary are HR's). */

/** HR: make the link (or a new one, which replaces the old). */
export class SendJoiningFormDto {
  @ApiProperty({
    example: '2027-01-05',
    description:
      'The "complete by" day: today or later in the work location, never after the joining date (BR-ONB-004)',
  })
  @IsString()
  @IsCalendarDay({ message: 'dueDate must be a real date YYYY-MM-DD' })
  dueDate: string;

  @ApiPropertyOptional({
    example: true,
    default: false,
    description:
      'Also make the joining form email (BR-ONB-024): a draft from the "Joining form" template to the candidate’s ' +
      'email on file, returned as `mail` for HR to send, edit or skip. Only for a case started from an offer ' +
      '(400 joining_form.email_needs_offer otherwise); false or left out = just the link, to copy',
  })
  @IsOptional()
  @IsBoolean()
  email?: boolean;
}

export class JoinerPersonalDto extends OmitType(OnboardingPersonalDto, ['fullName'] as const) {}
export class JoinerIdentityDto extends PickType(OnboardingIdentityDto, JOINER_IDENTITY) {}
export class JoinerBankDto extends PickType(OnboardingBankDto, JOINER_BANK) {}

/** The joiner's answers. Each section sent replaces the saved one; a secret (passport, Emirates ID, Aadhaar, PAN,
    account number, UAN) left out keeps its saved value, "" clears it. */
export class SaveJoiningFormDto {
  @ApiPropertyOptional({ type: JoinerPersonalDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => JoinerPersonalDto)
  personal?: JoinerPersonalDto;

  @ApiPropertyOptional({ type: JoinerIdentityDto, description: 'Secrets are never sent back (see `saved`)' })
  @IsOptional()
  @ValidateNested()
  @Type(() => JoinerIdentityDto)
  identity?: JoinerIdentityDto;

  @ApiPropertyOptional({ type: JoinerBankDto, description: 'Secrets are never sent back (see `saved`)' })
  @IsOptional()
  @ValidateNested()
  @Type(() => JoinerBankDto)
  bank?: JoinerBankDto;

  @ApiPropertyOptional({
    type: [OnboardingEmergencyDto],
    description: 'At most two: the first is required at submit, the second only once started',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @ValidateNested({ each: true })
  @Type(() => OnboardingEmergencyDto)
  emergency?: OnboardingEmergencyDto[];

  @ApiPropertyOptional({ type: [OnboardingEducationDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OnboardingEducationDto)
  education?: OnboardingEducationDto[];

  @ApiPropertyOptional({ type: [OnboardingExperienceRowDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OnboardingExperienceRowDto)
  experience?: OnboardingExperienceRowDto[];

  @ApiPropertyOptional({ type: [OnboardingFamilyDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OnboardingFamilyDto)
  family?: OnboardingFamilyDto[];

  @ApiPropertyOptional({ description: '"The details above are true and complete" — required at submit' })
  @IsOptional()
  @IsBoolean()
  declared?: boolean;
}
