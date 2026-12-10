import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, Matches, MaxLength, ValidateIf } from 'class-validator';
import { DECLINE_REASON_MAX, REFERRAL_PHONE_INPUT_MAX, REFERRAL_TEXT_MAX } from '../../domain/document-link.js';

/* What the candidate sends from the documents link (step 5a-ii, BR-HIR-023, 024, 026). The token travels in the
   X-Docs-Token header, never in the body or the URL of the API call (request logs record URLs). */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** A draft: only the fields sent change; null or "" clears one. */
export class SaveDocumentsDraftDto {
  @ApiPropertyOptional({
    example: true,
    description: 'Yes = willing to share the documents. To say no, decline instead (POST /public/documents/decline)',
  })
  @IsOptional()
  @IsBoolean()
  willing?: boolean;

  @ApiPropertyOptional({ example: 'Meera Nair', maxLength: REFERRAL_TEXT_MAX, nullable: true })
  @Transform(trim)
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(REFERRAL_TEXT_MAX)
  referralName?: string | null;

  @ApiPropertyOptional({ example: 'HR Manager', maxLength: REFERRAL_TEXT_MAX, nullable: true })
  @Transform(trim)
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(REFERRAL_TEXT_MAX)
  referralDesignation?: string | null;

  @ApiPropertyOptional({
    example: '+971 50 123 4567',
    maxLength: REFERRAL_PHONE_INPUT_MAX,
    nullable: true,
    description: '7–15 digits, optional leading +; spaces, dashes, dots and brackets are removed (400 when invalid)',
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(REFERRAL_PHONE_INPUT_MAX)
  referralPhone?: string | null;
}

/** The multipart form's text field (the file is the `file` field). */
export class UploadDocumentFileDto {
  @ApiProperty({ example: 'passport', description: 'The checklist item the file is for (items[].key)' })
  @IsString()
  @Matches(/^[a-z][a-z0-9-]{0,39}$/, { message: 'itemKey must be a checklist item key' })
  itemKey: string;
}

export class DeclineDocumentsDto {
  @ApiPropertyOptional({ example: 'I have accepted another offer', maxLength: DECLINE_REASON_MAX })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(DECLINE_REASON_MAX)
  reason?: string;
}
