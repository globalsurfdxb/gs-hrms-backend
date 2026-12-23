import { ApiProperty } from '@nestjs/swagger';
import {
  OnboardingEducationDto,
  OnboardingEmergencyDto,
  OnboardingExperienceRowDto,
  OnboardingFamilyDto,
} from './onboarding.dto.js';
import { JoinerBankDto, JoinerIdentityDto, JoinerPersonalDto } from './joining-form.dto.js';
import { OnboardingResponse } from './onboarding.response.js';

/* Joining form responses (O2). The joiner's page never carries a secret back — not even masked: `saved` says which
   ones hold a value. HR's summary of the form (`JoiningFormSummaryResponse`) is part of the case response. */

/** HR: a new link — shown once (only its hash is kept), with the case as it is now. */
export class JoiningFormLinkResponse {
  @ApiProperty({
    example: 'https://hrms.example.com/onboarding/form/2bW9…',
    description: 'The joiner’s page. Shown only here: copy it now, or send it with the joining email.',
  })
  linkUrl: string;
  @ApiProperty({ type: OnboardingResponse }) onboarding: OnboardingResponse;
  @ApiProperty({
    type: () => JoiningFormMailResponse,
    nullable: true,
    description:
      'The joining form email when `email` was asked for (BR-ONB-024): a DRAFT in the candidate’s emails for HR to ' +
      'send, edit or skip (hiring mail endpoints). Null when not asked for, or when it could not be made — the link ' +
      'still works: copy it',
  })
  mail: JoiningFormMailResponse | null;
}

/** The joining form email (onboarding O2 B2) — the same shape as the hiring screens' stage email (`StageMail`). */
export class JoiningFormMailResponse {
  @ApiProperty({ example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a10', description: 'GET /hiring/mail/messages/:id' })
  id: string;
  @ApiProperty({ enum: ['JOINING_FORM'] }) key: 'JOINING_FORM';
  @ApiProperty({ enum: ['DRAFT', 'QUEUED', 'SENT', 'FAILED', 'SKIPPED'] }) status: string;
  @ApiProperty({ type: [String], description: 'Fields it could not fill — HR writes them before sending' })
  missing: string[];
}

export class JoiningFormLocationResponse {
  @ApiProperty({ example: 'United Arab Emirates' }) name: string;
  @ApiProperty({ enum: ['UAE', 'INDIA'], description: 'Decides which identity and bank fields are asked' })
  template: 'UAE' | 'INDIA';
  @ApiProperty({ example: '+971' }) phoneCode: string;
  @ApiProperty({ example: 9 }) phoneDigits: number;
}

export class JoiningFormSavedResponse {
  @ApiProperty() passportNumber: boolean;
  @ApiProperty() emiratesId: boolean;
  @ApiProperty() aadhaar: boolean;
  @ApiProperty() pan: boolean;
  @ApiProperty() accountNumber: boolean;
  @ApiProperty() uan: boolean;
}

export class JoiningFormAnswersResponse {
  @ApiProperty({ type: JoinerPersonalDto }) personal: JoinerPersonalDto;
  @ApiProperty({ type: JoinerIdentityDto, description: 'Without the secrets' }) identity: JoinerIdentityDto;
  @ApiProperty({ type: JoinerBankDto, description: 'Without the secrets' }) bank: JoinerBankDto;
  @ApiProperty({ type: [OnboardingEmergencyDto] }) emergency: OnboardingEmergencyDto[];
  @ApiProperty({ type: [OnboardingEducationDto] }) education: OnboardingEducationDto[];
  @ApiProperty({ type: [OnboardingExperienceRowDto] }) experience: OnboardingExperienceRowDto[];
  @ApiProperty({ type: [OnboardingFamilyDto] }) family: OnboardingFamilyDto[];
  @ApiProperty() declared: boolean;
}

/** A file the joiner attached (BR-ONB-025) — its name and size, never a download. */
export class JoinerDocumentFileResponse {
  @ApiProperty({ example: 'photo.jpg' }) fileName: string;
  @ApiProperty({ example: 'image/jpeg' }) contentType: string;
  @ApiProperty({ example: 84210 }) sizeBytes: number;
  @ApiProperty({ example: '2026-12-23T09:30:00.000Z' }) uploadedAt: string;
}

/** One of the case's document slots the joiner may fill (BR-ONB-025). */
export class JoinerDocumentSlotResponse {
  @ApiProperty({ example: 'passport-photo', description: 'Slot key, used in /public/joining-form/documents/:slot' })
  slot: string;
  @ApiProperty({ example: 'Passport size photo' }) label: string;
  @ApiProperty({ description: 'Needed before the form can be sent (only the passport size photo)' })
  required: boolean;
  @ApiProperty({ description: 'PNG or JPG only (photos); the others also take PDF' }) imageOnly: boolean;
  @ApiProperty({
    enum: ['EMPTY', 'UPLOADED', 'RECEIVED'],
    description:
      'UPLOADED: the joiner’s own file — they may replace or remove it until they submit. RECEIVED: the HR team ' +
      'already has it (no details; it cannot be changed from the link)',
  })
  state: 'EMPTY' | 'UPLOADED' | 'RECEIVED';
  @ApiProperty({ type: JoinerDocumentFileResponse, nullable: true, description: 'Only when UPLOADED' })
  file: JoinerDocumentFileResponse | null;
}

/** After an upload or removal: the joiner's slots as they are now. */
export class JoiningFormDocumentsResponse {
  @ApiProperty({ type: [JoinerDocumentSlotResponse] }) documents: JoinerDocumentSlotResponse[];
}

/** The joiner's page (no sign-in). */
export class JoiningFormPageResponse {
  @ApiProperty({ enum: ['OPEN', 'SUBMITTED'], description: 'SUBMITTED: read-only, show the thank-you page' })
  status: 'OPEN' | 'SUBMITTED';
  @ApiProperty({ example: 'Zayd Rahman' }) name: string;
  @ApiProperty({ nullable: true, type: String, example: 'GS IT', description: 'The company they join' })
  company: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'QA Engineer', description: 'From the offer' })
  jobTitle: string | null;
  @ApiProperty({ nullable: true, type: String, example: '2027-01-10' }) joiningDate: string | null;
  @ApiProperty({ example: '2027-01-05' }) dueDate: string;
  @ApiProperty({ type: JoiningFormLocationResponse }) location: JoiningFormLocationResponse;
  @ApiProperty({ type: JoiningFormAnswersResponse }) answers: JoiningFormAnswersResponse;
  @ApiProperty({ type: JoiningFormSavedResponse, description: 'Which secrets hold a saved value' })
  saved: JoiningFormSavedResponse;
  @ApiProperty({
    type: [JoinerDocumentSlotResponse],
    description: 'The papers the joiner may attach, in the case list’s order (BR-ONB-025); empty once submitted',
  })
  documents: JoinerDocumentSlotResponse[];
  @ApiProperty({ nullable: true, type: String }) submittedAt: string | null;
}
