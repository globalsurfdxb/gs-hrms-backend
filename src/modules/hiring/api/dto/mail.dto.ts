import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { ATTACHMENT_OPTIONS, RULE_MODES, TEMPLATE_CATEGORIES } from '../../domain/mail-templates.js';

/* Requests for candidate email (step 8b). Bodies are plain text with {{fields}}: the server fills them and makes the
   HTML, so text from here is never sent as markup. */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const lowerTrim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const emails = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v)) : value;

export const MAX_BODY = 10_000;

export class SaveMailTemplateDto {
  @ApiProperty({ example: 'Second interview invitation', maxLength: 80 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name: string;

  @ApiProperty({ enum: TEMPLATE_CATEGORIES, example: 'INTERVIEW' })
  @IsIn(TEMPLATE_CATEGORIES)
  category: (typeof TEMPLATE_CATEGORIES)[number];

  @ApiProperty({ example: 'Second interview: {{job.title}}', maxLength: 200, description: 'One line; {{fields}}' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  subject: string;

  @ApiProperty({
    example: 'Hi {{candidate.firstName}},\n\nWe would like to meet you again on {{interview.date}}.',
    maxLength: MAX_BODY,
    description: 'Plain text with {{fields}}; blank lines make paragraphs',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_BODY)
  body: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Dubai',
    description: 'Only for candidates of this location; null or left out = every location',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  locationId?: string | null;

  @ApiPropertyOptional({
    enum: ATTACHMENT_OPTIONS,
    isArray: true,
    description: 'Labels only — nothing is attached yet',
  })
  @IsOptional()
  @ArrayMaxSize(ATTACHMENT_OPTIONS.length)
  @ArrayUnique()
  @IsIn(ATTACHMENT_OPTIONS, { each: true })
  attachments?: string[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'On a change: the template’s updatedAt as read (null if never changed) — a concurrent change is a 409',
  })
  @IsOptional()
  @IsISO8601()
  updatedAt?: string | null;
}

export class PreviewMailTemplateDto {
  @ApiPropertyOptional({ example: 'tpl-offer', description: 'A saved template; or send subject and body instead' })
  @ValidateIf((o: PreviewMailTemplateDto) => o.subject === undefined && o.body === undefined)
  @IsString()
  @MaxLength(60)
  templateId?: string;

  @ApiPropertyOptional({ example: 'Your offer: {{job.title}}', maxLength: 200 })
  @ValidateIf((o: PreviewMailTemplateDto) => o.templateId === undefined)
  @IsString()
  @MaxLength(200)
  subject?: string;

  @ApiPropertyOptional({ example: 'Hi {{candidate.firstName}},\n\n{{offer.link}}', maxLength: MAX_BODY })
  @ValidateIf((o: PreviewMailTemplateDto) => o.templateId === undefined)
  @IsString()
  @MaxLength(MAX_BODY)
  body?: string;
}

export class SetMailRuleDto {
  @ApiProperty({ type: String, nullable: true, example: 'tpl-shortlisted', description: 'null = no template' })
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(60)
  templateId: string | null;

  @ApiProperty({ enum: RULE_MODES, example: 'ASK', description: 'ASK = a draft waits for HR; AUTO = sent at once' })
  @IsIn(RULE_MODES)
  mode: (typeof RULE_MODES)[number];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'The rule’s updatedAt as read (null if never changed) — a concurrent change is a 409',
  })
  @IsOptional()
  @IsISO8601()
  updatedAt?: string | null;
}

export class SaveMailSettingsDto {
  @ApiProperty({ example: 'Global Surf IT Careers', maxLength: 100 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  fromName: string;

  @ApiProperty({
    example: 'careers@globalsurf.ae',
    description: 'Must be an address the mail account may send from',
  })
  @Transform(lowerTrim)
  @IsEmail({ require_tld: true })
  @MaxLength(254)
  fromAddress: string;

  @ApiProperty({ example: 'Global Surf IT · Talent Acquisition', maxLength: 1000, description: 'Plain text' })
  @IsString()
  @MaxLength(1000)
  signature: string;

  @ApiPropertyOptional({ description: 'The settings’ updatedAt as read — a concurrent change is a 409' })
  @IsOptional()
  @IsISO8601()
  updatedAt?: string;
}

/** CC / BCC: at most 5 each (fixed 2026-12-04). */
class Recipients {
  @ApiPropertyOptional({ type: [String], example: ['hiring.manager@example.com'], maxItems: 5 })
  @IsOptional()
  @Transform(emails)
  @ArrayMaxSize(5)
  @ArrayUnique()
  @IsEmail({ require_tld: true }, { each: true })
  @MaxLength(254, { each: true })
  cc?: string[];

  @ApiPropertyOptional({ type: [String], example: [], maxItems: 5 })
  @IsOptional()
  @Transform(emails)
  @ArrayMaxSize(5)
  @ArrayUnique()
  @IsEmail({ require_tld: true }, { each: true })
  @MaxLength(254, { each: true })
  bcc?: string[];
}

export class ComposeMailDto extends Recipients {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Which application it is about; needed when the candidate has more than one you can see',
  })
  @IsOptional()
  @IsUUID()
  applicationId?: string;

  @ApiPropertyOptional({ example: 'tpl-shortlisted', description: 'The template it started from, if any (log only)' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  templateId?: string;

  @ApiProperty({ example: 'Next steps for {{job.title}}', maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  subject: string;

  @ApiProperty({
    example: 'Hi {{candidate.firstName}},\n\nThank you for your time today.\n\nKind regards,\n{{recruiter.name}}',
    maxLength: MAX_BODY,
    description: 'Plain text; {{fields}} are filled by the server — any it cannot fill is a 400',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_BODY)
  body: string;
}

export class SendDraftDto extends Recipients {
  @ApiPropertyOptional({ example: 'Your offer: Network Engineer', maxLength: 300, description: 'Edited subject' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  subject?: string;

  @ApiPropertyOptional({
    maxLength: MAX_BODY,
    description: 'Edited body (plain text). Keep markers such as [offer link] where the link should go.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_BODY)
  body?: string;

  @ApiProperty({ description: 'The email’s updatedAt as read — a concurrent change is a 409' })
  @IsISO8601()
  updatedAt: string;
}

export class SkipDraftDto {
  @ApiProperty({ description: 'The email’s updatedAt as read — a concurrent change is a 409' })
  @IsISO8601()
  updatedAt: string;
}

export const MAIL_STATUSES = ['DRAFT', 'QUEUED', 'SENT', 'FAILED', 'SKIPPED'] as const;
export const MAIL_TRIGGERS = [
  'APPLIED',
  'SCREENING',
  'TECHNICAL_INTERVIEW',
  'HR_INTERVIEW',
  'OFFER',
  'OFFER_SENT',
  'HIRED',
  'REJECTED',
  'INTERVIEW_SCHEDULED',
  'INTERVIEW_RESCHEDULED',
  'DOCS_REQUESTED',
  'DOCS_NEEDS_CHANGES',
  'DOCS_VERIFIED',
  'MANUAL',
  'JOINING_FORM',
] as const;

export class ListMailQuery {
  @ApiPropertyOptional({ example: 'offer', description: 'Subject, recipient or template name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: MAIL_STATUSES })
  @IsOptional()
  @IsIn(MAIL_STATUSES)
  status?: (typeof MAIL_STATUSES)[number];

  @ApiPropertyOptional({ enum: MAIL_TRIGGERS })
  @IsOptional()
  @IsIn(MAIL_TRIGGERS)
  trigger?: (typeof MAIL_TRIGGERS)[number];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  candidateId?: string;

  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 50, default: 50, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
}
