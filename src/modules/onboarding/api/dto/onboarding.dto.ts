import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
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
import { IsCalendarDay } from '../../../../shared/time/is-calendar-day.decorator.js';

/* Onboarding requests (O1a). Saves are lenient on purpose — the wizard autosaves half-typed values — so fields are
   bounded strings here; every field rule (formats, required fields, references) is checked at submit (O1b). */

/** An optional bounded text field. */
const Text = (max: number, example?: string, description?: string) =>
  applyDecorators(
    ApiPropertyOptional({ maxLength: max, example, description }),
    IsOptional(),
    IsString(),
    MaxLength(max),
  );

/** An optional calendar day, YYYY-MM-DD, or "" to clear. */
const Day = (example = '2027-01-10') =>
  applyDecorators(
    ApiPropertyOptional({ example, description: 'YYYY-MM-DD, or "" to clear' }),
    IsOptional(),
    IsString(),
    IsCalendarDay({ allowEmpty: true, message: 'must be a real date YYYY-MM-DD' }),
  );

const SECRET = 'Secret: returned masked. Leave out to keep the stored value, "" to clear it, or send a new value.';

export class OnboardingPersonalDto {
  @Text(150, 'Zayd Rahman', 'UAE: as per passport. India: built from the parts') fullName?: string;
  @Text(60, 'Rahul') firstName?: string;
  @Text(60) middleName?: string;
  @Text(60, 'Pillai') lastName?: string;
  @Text(20, '501234567', 'Local digits (the location phone code is added at submit)') personalMobile?: string;
  @Text(254, 'zayd.rahman@example.com') personalEmail?: string;
  @Day('1995-04-12') dob?: string;
  @Text(60, 'UAE') nationality?: string;
  @Text(60) nationalityOther?: string;
  @Text(20, 'Male') gender?: string;
  @Text(20, 'Single') maritalStatus?: string;
  @Text(5, 'O+') bloodGroup?: string;
  @Text(500) currentAddress?: string;
  @Text(500) permanentAddress?: string;
}

export class OnboardingEmploymentDto {
  @Text(40, undefined, 'Company id') companyId?: string;
  @Text(40, undefined, 'Department id') departmentId?: string;
  @Text(40, undefined, 'Designation id') designationId?: string;
  @Text(40, undefined, 'Reporting manager (employee id)') managerId?: string;
  @Text(20, 'Permanent') employmentType?: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'The system role requested — applied only on approval (D6)' })
  @IsOptional()
  @IsUUID()
  roleId?: string;
  @Text(254, 'zayd@gs-it.ae') workEmail?: string;
  @Day() joiningDate?: string;
  @Text(60) seating?: string;
  @Text(20) workPhone?: string;
  @Text(20) extension?: string;
}

export class OnboardingIdentityDto {
  @Text(150) passportName?: string;
  @Text(30, 'N1234567', SECRET) passportNumber?: string;
  @Day() passportExpiry?: string;
  @Text(30, '784-1990-1234567-1', SECRET) emiratesId?: string;
  @Day() emiratesIdExpiry?: string;
  @Day() visaExpiry?: string;
  @Day() labourCardIssue?: string;
  @Day() labourCardExpiry?: string;
  @Text(150) aadhaarName?: string;
  @Text(20, '1234 5678 9012', SECRET) aadhaar?: string;
  @Text(150) panName?: string;
  @Text(20, 'ABCDE1234F', SECRET) pan?: string;
}

export class OnboardingBankDto {
  @Text(30, 'WPS Transfer') paymentMode?: string;
  @Text(100) bankName?: string;
  @Text(150) accountName?: string;
  @Text(40, 'AE070331234567890123456', SECRET) accountNumber?: string;
  @Text(20) branchCode?: string;
  @Text(100) branchName?: string;
  @Text(5, 'Yes') pfEnrolled?: string;
  @Text(20, '100200300400', SECRET) uan?: string;
  @Text(20) uanMobile?: string;
  @Text(30) pfMemberId?: string;
  @Text(20, 'Eligible') epsEligibility?: string;
}

export class OnboardingEmergencyDto {
  @ApiProperty({ example: 'Local Emergency Contact (UAE)' }) @IsString() @MaxLength(60) group: string;
  @ApiProperty({ example: 'Amina Rahman' }) @IsString() @MaxLength(150) name: string;
  @ApiProperty({ example: 'Sister' }) @IsString() @MaxLength(60) relationship: string;
  @ApiProperty({ example: '501234567' }) @IsString() @MaxLength(30) mobile: string;
}

export class OnboardingExperienceRowDto {
  @ApiProperty() @IsString() @MaxLength(150) company: string;
  @ApiProperty() @IsString() @MaxLength(100) title: string;
  @ApiProperty() @IsString() @MaxLength(100) location: string;
  @ApiProperty({ example: '2021-03-01' }) @IsString() @IsCalendarDay({ allowEmpty: true }) from: string;
  @ApiProperty({ example: '2024-02-29' }) @IsString() @IsCalendarDay({ allowEmpty: true }) to: string;
  @ApiProperty({ example: 'Onsite' }) @IsString() @MaxLength(20) mode: string;
}

export class OnboardingExperienceDto {
  @ApiProperty({ example: '6 years' }) @IsString() @MaxLength(40) totalExperience: string;
  @ApiProperty({ type: [OnboardingExperienceRowDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OnboardingExperienceRowDto)
  rows: OnboardingExperienceRowDto[];
}

export class OnboardingEducationDto {
  @ApiProperty() @IsString() @MaxLength(100) qualification: string;
  @ApiProperty() @IsString() @MaxLength(150) institution: string;
  @ApiProperty() @IsString() @MaxLength(150) course: string;
  @ApiProperty() @IsString() @MaxLength(150) field: string;
  @ApiProperty({ example: '2014' }) @IsString() @MaxLength(4) startYear: string;
  @ApiProperty({ example: '2018' }) @IsString() @MaxLength(4) endYear: string;
}

export class OnboardingFamilyDto {
  @ApiProperty() @IsString() @MaxLength(150) name: string;
  @ApiProperty() @IsString() @MaxLength(60) relationship: string;
  @ApiProperty() @IsString() @MaxLength(100) occupation: string;
  @ApiProperty({ example: '' }) @IsString() @IsCalendarDay({ allowEmpty: true }) dob: string;
}

export class OnboardingMoneyLineDto {
  @ApiProperty({ example: 'Basic Salary' }) @IsString() @MinLength(1) @MaxLength(60) label: string;
  @ApiProperty({ example: '9000.00', description: 'Monthly; decimal as a string' })
  @IsString()
  @Matches(/^\d{1,12}(\.\d{1,2})?$/, { message: 'amount must be a positive decimal with at most 2 places' })
  amount: string;
}

export class OnboardingSalaryDto {
  @ApiProperty({ type: [OnboardingMoneyLineDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OnboardingMoneyLineDto)
  earnings: OnboardingMoneyLineDto[];
  @ApiProperty({ type: [OnboardingMoneyLineDto], description: 'Typed deductions only; statutory ones are computed' })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OnboardingMoneyLineDto)
  deductions: OnboardingMoneyLineDto[];
  @ApiProperty({ description: 'India: PF on the full wage, above the ceiling' }) @IsBoolean() pfFullWage: boolean;
}

export class OnboardingDocumentsDto {
  @ApiProperty({ example: { 'Passport Copy': '2031-05-01' }, description: 'Document → expiry date' })
  @IsObject()
  expiries: Record<string, string>;
  @ApiProperty({ example: {}, description: `Document → free-text details. ${SECRET}` })
  @IsObject()
  details: Record<string, string>;
  @ApiProperty() @IsBoolean() notifyEmployee: boolean;
  @ApiProperty({ example: [90, 60, 30, 7] })
  @IsArray()
  @ArrayMaxSize(10)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(365, { each: true })
  reminderDays: number[];
  @ApiProperty({ example: ['Employee', 'HR'] })
  @IsArray()
  @ArrayMaxSize(5)
  @IsIn(['Employee', 'HR', 'Reporting manager'], { each: true })
  reminderTo: string[];
}

export class OnboardingAssetsDto {
  @ApiProperty({ example: ['Laptop', 'Access card'] })
  @IsArray()
  @ArrayMaxSize(10)
  @IsIn(['Laptop', 'Monitor', 'Phone', 'Access card', 'SIM', 'Headset', 'Software licence'], { each: true })
  flags: string[];
}

export class StartOnboardingDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'An accepted offer: the wizard is prefilled from it' })
  @IsOptional()
  @IsUUID()
  offerId?: string;
  @ApiPropertyOptional({ example: 'Dubai', description: 'By hand (no offer): the work location' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  locationId?: string;
  @ApiPropertyOptional({ example: 'Zayd Rahman', description: 'By hand (no offer): the joiner’s name' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name?: string;
}

export class SaveOnboardingDto {
  @ApiProperty({ description: 'The updatedAt you read (409 onboarding.changed otherwise)' })
  @IsDateString()
  updatedAt: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 10, description: 'The step reached; never goes back' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  step?: number;
  @ApiPropertyOptional({ example: 'Kochi', description: 'A new work location clears what depends on it' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  locationId?: string;
  @ApiPropertyOptional({ type: OnboardingPersonalDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => OnboardingPersonalDto)
  personal?: OnboardingPersonalDto;
  @ApiPropertyOptional({ type: OnboardingEmploymentDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => OnboardingEmploymentDto)
  employment?: OnboardingEmploymentDto;
  @ApiPropertyOptional({ type: OnboardingIdentityDto, description: 'Needs Identity & bank → Edit' })
  @IsOptional()
  @ValidateNested()
  @Type(() => OnboardingIdentityDto)
  identity?: OnboardingIdentityDto;
  @ApiPropertyOptional({ type: [OnboardingEmergencyDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => OnboardingEmergencyDto)
  emergency?: OnboardingEmergencyDto[];
  @ApiPropertyOptional({ type: OnboardingExperienceDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => OnboardingExperienceDto)
  experience?: OnboardingExperienceDto;
  @ApiPropertyOptional({ type: [OnboardingEducationDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OnboardingEducationDto)
  education?: OnboardingEducationDto[];
  @ApiPropertyOptional({ type: [OnboardingFamilyDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OnboardingFamilyDto)
  family?: OnboardingFamilyDto[];
  @ApiPropertyOptional({ type: OnboardingBankDto, description: 'Needs Identity & bank → Edit' })
  @IsOptional()
  @ValidateNested()
  @Type(() => OnboardingBankDto)
  bank?: OnboardingBankDto;
  @ApiPropertyOptional({ type: OnboardingSalaryDto, description: 'Needs Salary → Edit' })
  @IsOptional()
  @ValidateNested()
  @Type(() => OnboardingSalaryDto)
  salary?: OnboardingSalaryDto;
  @ApiPropertyOptional({ type: OnboardingDocumentsDto, description: 'details need Identity & bank → Edit' })
  @IsOptional()
  @ValidateNested()
  @Type(() => OnboardingDocumentsDto)
  documents?: OnboardingDocumentsDto;
  @ApiPropertyOptional({ type: OnboardingAssetsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => OnboardingAssetsDto)
  assets?: OnboardingAssetsDto;
}

export class DiscardOnboardingQuery {
  @ApiProperty({ description: 'The updatedAt you read' }) @IsDateString() updatedAt: string;
}

export class SalaryPreviewDto {
  @ApiProperty({ type: [OnboardingMoneyLineDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OnboardingMoneyLineDto)
  earnings: OnboardingMoneyLineDto[];
  @ApiProperty({ type: [OnboardingMoneyLineDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OnboardingMoneyLineDto)
  deductions: OnboardingMoneyLineDto[];
  @ApiProperty() @IsBoolean() pfFullWage: boolean;
}

export const ONBOARDING_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'SENT_BACK', 'APPROVED', 'DISCARDED'] as const;

export class ListOnboardingQuery {
  @ApiPropertyOptional({ enum: ONBOARDING_STATUSES, description: 'Discarded cases only when asked for' })
  @IsOptional()
  @IsIn(ONBOARDING_STATUSES)
  status?: (typeof ONBOARDING_STATUSES)[number];
  @ApiPropertyOptional({ example: 'Dubai' }) @IsOptional() @IsString() @MaxLength(40) locationId?: string;
  @ApiPropertyOptional({ description: 'Name or code' }) @IsOptional() @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize?: number;
}

/** Submit / resubmit: the version you read. */
export class OnboardingVersionDto {
  @ApiProperty({ description: 'The updatedAt you read (409 onboarding.changed otherwise)' })
  @IsDateString()
  updatedAt: string;
}

export class ApproveOnboardingDto extends OnboardingVersionDto {
  @ApiPropertyOptional({ example: 'All documents seen', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class SendBackOnboardingDto extends OnboardingVersionDto {
  @ApiProperty({ example: 'The IBAN does not match the bank letter', minLength: 1, maxLength: 500 })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  note: string;
}

/** Hiring 5a-ii PR 4 (Q19): which pre-offer file to put into the slot. */
export class UsePreOfferDocumentDto {
  @ApiProperty({
    example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a10',
    description: 'documents.preOffer.items[].files[].fileId of the case — a verified file only',
  })
  @IsUUID()
  fileId: string;
}
