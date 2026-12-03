import { ApiProperty } from '@nestjs/swagger';
import { PersonRefResponse, RefResponse } from './common.response.js';

/* Response shapes for offer-letter templates and settings (step 6a). Built field by field in the service. */

export class LetterFieldResponse {
  @ApiProperty({ example: 'candidate.firstName' }) key: string;
  @ApiProperty({ example: 'Candidate first name' }) label: string;
  @ApiProperty({ description: 'Inserts a table or list' }) html: boolean;
}

export class LetterSettingsResponse {
  @ApiProperty({ example: 'Dubai' }) locationId: string;
  @ApiProperty() perCompany: boolean;
  @ApiProperty({ example: 'Muneer' }) signatoryName: string;
  @ApiProperty({ example: 'General Manager' }) signatoryTitle: string;
  @ApiProperty({ example: 'Global Surf IT LLC' }) legalEntity: string;
  @ApiProperty({ example: '' }) footer: string;
  @ApiProperty({ description: 'False = never saved; these are the defaults' }) saved: boolean;
  @ApiProperty({ type: String, nullable: true }) updatedAt: string | null;
  @ApiProperty({ type: PersonRefResponse, nullable: true }) updatedBy: PersonRefResponse | null;
}

export const TEMPLATE_SOURCES = ['UPLOAD', 'EDITED', 'RESET'] as const;

export class LetterTemplateVersionResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 2 }) version: number;
  @ApiProperty({ enum: TEMPLATE_SOURCES }) source: string;
  @ApiProperty({ type: String, nullable: true, example: 'Offer letter 2026.docx' }) fileName: string | null;
  @ApiProperty({ type: PersonRefResponse }) createdBy: PersonRefResponse;
  @ApiProperty() createdAt: string;
}

export class LetterSlotResponse {
  @ApiProperty({ example: 'Dubai' }) locationId: string;
  @ApiProperty({ type: RefResponse, nullable: true, description: 'null = the location’s own template' })
  company: RefResponse | null;
  @ApiProperty({ description: 'A saved template (not the built-in letter) is in this slot' }) custom: boolean;
  @ApiProperty({ type: LetterTemplateVersionResponse, nullable: true, description: 'The newest version, if any' })
  latest: LetterTemplateVersionResponse | null;
  @ApiProperty({
    enum: ['COMPANY', 'LOCATION', 'BUILT_IN'],
    description: 'Which template a letter from this slot uses now (BR-HIR-029)',
  })
  usedSource: string;
}

export class LetterLocationResponse {
  @ApiProperty({ example: 'Dubai' }) id: string;
  @ApiProperty({ example: 'Dubai' }) name: string;
  @ApiProperty({ enum: ['UAE', 'INDIA'] }) country: string;
  @ApiProperty({ type: LetterSettingsResponse }) settings: LetterSettingsResponse;
  @ApiProperty({ type: LetterSlotResponse, isArray: true, description: 'The location slot, then one per company' })
  slots: LetterSlotResponse[];
}

export class LetterTemplatesOverviewResponse {
  @ApiProperty({ type: LetterLocationResponse, isArray: true }) locations: LetterLocationResponse[];
  @ApiProperty({ type: LetterFieldResponse, isArray: true }) fields: LetterFieldResponse[];
}

export class LetterTemplateResponse {
  @ApiProperty({ example: 'Dubai' }) locationId: string;
  @ApiProperty({ type: RefResponse, nullable: true }) company: RefResponse | null;
  @ApiProperty({ enum: ['COMPANY', 'LOCATION', 'BUILT_IN'], description: 'Where the HTML below comes from' })
  source: string;
  @ApiProperty({ description: 'The template body in use for this slot (sanitised), with {{fields}}' }) html: string;
  @ApiProperty({ type: String, isArray: true, description: 'Fields the system cannot fill — they block Send' })
  unknownFields: string[];
  @ApiProperty({ type: String, isArray: true, description: 'Conversion notes after an upload' }) notes: string[];
  @ApiProperty({
    type: LetterTemplateVersionResponse,
    isArray: true,
    description: 'This slot’s versions, newest first',
  })
  history: LetterTemplateVersionResponse[];
}

export class LetterPreviewResponse {
  @ApiProperty({ description: 'A complete HTML page (letterhead, body, footer) filled in with sample values' })
  html: string;
  @ApiProperty({ type: String, isArray: true, description: 'Fields left unfilled' }) missing: string[];
}
