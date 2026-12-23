import { ApiProperty } from '@nestjs/swagger';
import {
  OnboardingAssetsDto,
  OnboardingBankDto,
  OnboardingEducationDto,
  OnboardingEmergencyDto,
  OnboardingEmploymentDto,
  OnboardingExperienceDto,
  OnboardingFamilyDto,
  OnboardingIdentityDto,
  OnboardingMoneyLineDto,
  ONBOARDING_STATUSES,
  OnboardingPersonalDto,
} from './onboarding.dto.js';

/* Onboarding responses (O1a). Built field by field in the service; secrets are masked, identity / bank need
   Identity & bank → View and salary needs Salary → View (null without them). */

type Status = (typeof ONBOARDING_STATUSES)[number];
const JOINING_FORM_STATUSES = ['SENT', 'OPENED', 'SUBMITTED', 'REVOKED'] as const;

export class OnboardingPersonResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'GS-119' }) employeeCode: string;
  @ApiProperty({ example: 'Hana Hussain' }) name: string;
}

export class OnboardingOfferRefResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'OFF-0003' }) code: string;
}

export class OnboardingLocationResponse {
  @ApiProperty({ example: 'Dubai' }) id: string;
  @ApiProperty({ example: 'United Arab Emirates' }) name: string;
  @ApiProperty({ enum: ['UAE', 'INDIA'] }) template: 'UAE' | 'INDIA';
  @ApiProperty({ example: 'AED' }) currency: string;
  @ApiProperty({ example: '+971' }) phoneCode: string;
  @ApiProperty({ example: 9 }) phoneDigits: number;
}

export class OnboardingRowResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'ONB-0001' }) code: string;
  @ApiProperty({ enum: ONBOARDING_STATUSES }) status: Status;
  @ApiProperty({ example: 4, description: 'Furthest wizard step reached (1–10)' }) step: number;
  @ApiProperty({ example: 40 }) progress: number;
  @ApiProperty({ example: 'Zayd Rahman' }) name: string;
  @ApiProperty({ example: 'Dubai' }) locationId: string;
  @ApiProperty({ nullable: true, example: '2027-01-10' }) joiningDate: string | null;
  @ApiProperty({ type: OnboardingOfferRefResponse, nullable: true, description: 'null = started by hand' })
  offer: OnboardingOfferRefResponse | null;
  @ApiProperty({ type: OnboardingPersonResponse }) createdBy: OnboardingPersonResponse;
  @ApiProperty() updatedAt: string;
  @ApiProperty({
    enum: JOINING_FORM_STATUSES,
    nullable: true,
    description: 'The joining form (O2); null = none made yet',
  })
  joiningFormStatus: (typeof JOINING_FORM_STATUSES)[number] | null;
}

export class OnboardingListResponse {
  @ApiProperty({ type: [OnboardingRowResponse] }) items: OnboardingRowResponse[];
  @ApiProperty({ example: 3 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 50 }) pageSize: number;
}

export class OnboardingSummaryResponse {
  @ApiProperty({ example: 2, description: 'DRAFT or SENT_BACK' }) inProgress: number;
  @ApiProperty({ example: 1 }) awaitingApproval: number;
  @ApiProperty({ example: 2, description: 'Joining date within the next 30 days (not approved yet)' })
  startingIn30Days: number;
  @ApiProperty({ example: 55, nullable: true, description: 'Average progress of open cases, percent' })
  averageProgress: number | null;
}

export class ReadyOfferResponse {
  @ApiProperty() offerId: string;
  @ApiProperty({ example: 'OFF-0003' }) code: string;
  @ApiProperty({ example: 'Priya Nair' }) candidateName: string;
  @ApiProperty({ example: 'Network Engineer' }) jobTitle: string;
  @ApiProperty({ example: 'Dubai' }) locationId: string;
  @ApiProperty({ example: '2027-01-10' }) joiningDate: string;
}

export class ReadyOffersResponse {
  @ApiProperty({ type: [ReadyOfferResponse], description: 'Accepted, no employee and no open onboarding' })
  items: ReadyOfferResponse[];
}

export class SalaryPreviewResponse {
  @ApiProperty({ type: [OnboardingMoneyLineDto], description: 'The employee’s statutory deductions, saved at submit' })
  deductions: OnboardingMoneyLineDto[];
  @ApiProperty({
    example: { gross: 30000, epfEmployer: 550, monthlyCtc: 32170.54 },
    description: 'Display-only figures (indicative, BR-ONB-007)',
  })
  figures: Record<string, number>;
  @ApiProperty({ example: 27491.67 }) netPay: number;
}

export class OnboardingSalaryResponse {
  @ApiProperty({ type: [OnboardingMoneyLineDto] }) earnings: OnboardingMoneyLineDto[];
  @ApiProperty({ type: [OnboardingMoneyLineDto], description: 'Typed deductions' })
  deductions: OnboardingMoneyLineDto[];
  @ApiProperty() pfFullWage: boolean;
  @ApiProperty({ type: [OnboardingMoneyLineDto], description: 'Offer lines the prefill could not map' })
  unmapped: OnboardingMoneyLineDto[];
  @ApiProperty({ type: SalaryPreviewResponse }) preview: SalaryPreviewResponse;
}

export class OnboardingDocumentFileResponse {
  @ApiProperty({ example: 'passport-front.pdf' }) fileName: string;
  @ApiProperty({ example: 'application/pdf' }) contentType: string;
  @ApiProperty({ example: 182044 }) sizeBytes: number;
  @ApiProperty({ example: '2026-12-08T10:15:00.000Z' }) uploadedAt: string;
  @ApiProperty({ description: 'The joiner attached it on their joining form (BR-ONB-025)' }) fromJoiner: boolean;
}

export class OnboardingDocumentSlotResponse {
  @ApiProperty({ example: 'passport-front', description: 'Slot key, used in the document routes' }) slot: string;
  @ApiProperty({
    example: 'Passport Copy',
    description: "The document's name in the location's list (the key of expiries and details)",
  })
  document: string;
  @ApiProperty({ example: 'Passport Copy: Front page' }) label: string;
  @ApiProperty({ description: 'Counts towards "n of m required" (D10: a warning, never a refusal)' }) required: boolean;
  @ApiProperty({
    enum: ['identityBank', 'salary'],
    nullable: true,
    description: 'Also needs Identity & bank or Salary: View to download, Edit to upload or remove',
  })
  needs: 'identityBank' | 'salary' | null;
  @ApiProperty({ description: 'PNG or JPG only (photos)' }) imageOnly: boolean;
  @ApiProperty() uploaded: boolean;
  @ApiProperty({
    type: OnboardingDocumentFileResponse,
    nullable: true,
    description: 'null when nothing is uploaded, or when you may not download this slot',
  })
  file: OnboardingDocumentFileResponse | null;
  @ApiProperty({ description: 'You may download it (uploaded; Onboarding → View, plus `needs` → View)' })
  canDownload: boolean;
  @ApiProperty({
    description: 'You may upload or remove (DRAFT or SENT_BACK; Onboarding → Edit, plus `needs` → Edit)',
  })
  canChange: boolean;
}

export class RequiredDocumentsResponse {
  @ApiProperty({ example: 10, description: 'Required documents in the list; a two-sided one counts once' })
  total: number;
  @ApiProperty({ example: 7, description: 'Complete (both sides of a two-sided one)' }) uploaded: number;
  @ApiProperty({ example: ['Labour Card', 'Residence Visa', 'Emirates ID'] }) missing: string[];
}

export class PreOfferFileResponse {
  @ApiProperty({ example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a10', description: 'Send as fileId to use it for a slot' })
  fileId: string;
  @ApiProperty({ example: 'passport.pdf' }) fileName: string;
  @ApiProperty({ example: 'application/pdf' }) contentType: string;
  @ApiProperty({ example: 182044 }) sizeBytes: number;
  @ApiProperty({ example: '2026-11-02T09:30:00.000Z' }) uploadedAt: string;
  @ApiProperty({ type: String, nullable: true, example: 'passport-front', description: 'The slot it fills, if any' })
  usedIn: string | null;
  @ApiProperty({
    description:
      'You may put it into an empty slot (verified, not in a slot yet, case open; Onboarding → Edit, plus the ' +
      'item’s `needs` → View and the slot’s `needs` → Edit)',
  })
  canUse: boolean;
}

export class PreOfferItemResponse {
  @ApiProperty({ example: 'passport', description: 'The hiring checklist key' }) key: string;
  @ApiProperty({ example: 'Passport copy' }) label: string;
  @ApiProperty({ description: 'Verified by HR before the offer — only verified files may be reused' })
  verified: boolean;
  @ApiProperty({
    enum: ['identityBank', 'salary'],
    nullable: true,
    description: 'Identity documents need Identity & bank → View to see the files; payslips Salary → View',
  })
  needs: 'identityBank' | 'salary' | null;
  @ApiProperty({ example: 1 }) fileCount: number;
  @ApiProperty({ type: [PreOfferFileResponse], description: 'Empty when you may not see this item’s files' })
  files: PreOfferFileResponse[];
}

export class PreOfferReferralResponse {
  @ApiProperty({ example: 'Meera Nair' }) name: string;
  @ApiProperty({ example: 'HR Manager' }) designation: string;
  @ApiProperty({ example: '+971501234567', description: 'The referee’s work contact (hiring D6)' }) phone: string;
  @ApiProperty() verified: boolean;
}

/** Hiring 5a-ii PR 4 (Q19): what was collected before the offer letter, for a case started from an offer. */
export class PreOfferDocumentsResponse {
  @ApiProperty({ type: [PreOfferItemResponse], description: 'Items with files, in checklist order' })
  items: PreOfferItemResponse[];
  @ApiProperty({ type: PreOfferReferralResponse, nullable: true, description: 'The background-verification referral' })
  referral: PreOfferReferralResponse | null;
}

/** The case's document slots and the required count (O3, D10). */
export class OnboardingDocumentSlotsResponse {
  @ApiProperty({ type: [OnboardingDocumentSlotResponse], description: "The location's list, in the wizard's order" })
  slots: OnboardingDocumentSlotResponse[];
  @ApiProperty({ type: RequiredDocumentsResponse }) required: RequiredDocumentsResponse;
  @ApiProperty({
    type: PreOfferDocumentsResponse,
    nullable: true,
    description:
      'Collected before the offer letter (hiring step 5a-ii; null for a case started by hand or when nothing was ' +
      'collected). Verified files with an obvious slot fill it when the case starts; use the others with POST ' +
      '…/documents/:slot/pre-offer. A reused file is linked, not copied: removing it from a slot only unlinks it.',
  })
  preOffer: PreOfferDocumentsResponse | null;
}

export class OnboardingDocumentsResponse extends OnboardingDocumentSlotsResponse {
  @ApiProperty({ example: { 'Passport Copy': '2031-05-01' } }) expiries: Record<string, string>;
  @ApiProperty({
    nullable: true,
    example: { 'Passport Copy': '••••••••4567' },
    description: 'Masked; null without Identity & bank → View',
  })
  details: Record<string, string> | null;
  @ApiProperty() notifyEmployee: boolean;
  @ApiProperty({ example: [90, 60, 30, 7] }) reminderDays: number[];
  @ApiProperty({ example: ['Employee', 'HR'] }) reminderTo: string[];
}

/** The joiner's own form on the case (O2): its state only, never an answer. */
export class JoiningFormSummaryResponse {
  @ApiProperty({ enum: JOINING_FORM_STATUSES }) status: (typeof JOINING_FORM_STATUSES)[number];
  @ApiProperty({ example: '2027-01-05', description: 'Complete by' }) dueDate: string;
  @ApiProperty({ example: '2027-01-10', description: 'The link works until this day (D9: due + 7, ≤ joining date)' })
  lastDay: string;
  @ApiProperty({ description: 'Whether the link opens today (BR-ONB-003); a submitted form opens read-only' })
  linkWorks: boolean;
  @ApiProperty() sentAt: string;
  @ApiProperty({ type: OnboardingPersonResponse }) sentBy: OnboardingPersonResponse;
  @ApiProperty({ nullable: true, type: String }) openedAt: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'The joiner last saved' }) savedAt: string | null;
  @ApiProperty({ nullable: true, type: String }) submittedAt: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'HR last filled the case from it' })
  importedAt: string | null;
  @ApiProperty({ nullable: true, type: String }) revokedAt: string | null;
}

export class OnboardingEventResponse {
  @ApiProperty() id: string;
  @ApiProperty() at: string;
  @ApiProperty({ example: 'Hana Hussain' }) by: string;
  @ApiProperty({ example: 'saved' }) action: string;
  @ApiProperty({ nullable: true, example: 'Steps: personal · Step 2 of 10' }) note: string | null;
}

export class OnboardingViewerResponse {
  @ApiProperty({ description: 'May change identity and bank (Identity & bank → Edit)' }) editIdentityBank: boolean;
  @ApiProperty({ description: 'May change salary (Salary → Edit)' }) editSalary: boolean;
  @ApiProperty({ description: 'May save (Onboarding → Edit, and the case is DRAFT or SENT_BACK)' }) edit: boolean;
  @ApiProperty({ description: 'May discard (DRAFT; Onboarding → Delete, or Edit for your own case)' }) discard: boolean;
  @ApiProperty({ description: 'May submit (DRAFT; Onboarding → Add)' }) submit: boolean;
  @ApiProperty({ description: 'May resubmit (SENT_BACK; Onboarding → Edit)' }) resubmit: boolean;
  @ApiProperty({
    description: 'May send back (PENDING_APPROVAL; Onboarding → Edit; not the person who submitted it)',
  })
  decide: boolean;
  @ApiProperty({
    description: 'May approve: as decide, and not anyone who saved the case (BR-ONB-014)',
  })
  approve: boolean;
  @ApiProperty({
    description:
      'May make the joining form link, or a new one (as edit, plus Identity & bank → View; the joiner has not submitted)',
  })
  sendJoiningForm: boolean;
  @ApiProperty({
    description: 'May fill the case from the submitted form (as edit, plus Identity & bank → Edit)',
  })
  importJoiningForm: boolean;
}

export class OnboardingEmployeeResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'GS-157' }) employeeCode: string;
  @ApiProperty({ enum: ['ONBOARDING', 'ACTIVE', 'OFFBOARDING', 'INACTIVE'] }) status: string;
}

export class OnboardingRoleResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'Employee' }) name: string;
}

export class OnboardingProblemResponse {
  @ApiProperty({ example: 3, description: 'Wizard step 1–10 that fixes it' }) step: number;
  @ApiProperty({ example: 'identity.pan' }) field: string;
  @ApiProperty({ example: 'PAN looks like ABCDE1234F' }) message: string;
}

export class OnboardingResponse extends OnboardingRowResponse {
  @ApiProperty({ type: OnboardingLocationResponse }) location: OnboardingLocationResponse;
  @ApiProperty({ nullable: true, description: 'Set on submit (O1b)' }) employeeId: string | null;
  @ApiProperty({ type: OnboardingEmployeeResponse, nullable: true, description: 'The employee created on submit' })
  employee: OnboardingEmployeeResponse | null;
  @ApiProperty({
    type: OnboardingRoleResponse,
    nullable: true,
    description: 'Applied on approval (D6); null = Employee',
  })
  requestedRole: OnboardingRoleResponse | null;
  @ApiProperty({ type: OnboardingPersonResponse, nullable: true, description: 'Who last submitted or resubmitted' })
  submittedBy: OnboardingPersonResponse | null;
  @ApiProperty({ nullable: true }) submittedAt: string | null;
  @ApiProperty({ type: OnboardingPersonResponse, nullable: true }) decidedBy: OnboardingPersonResponse | null;
  @ApiProperty({ nullable: true }) decidedAt: string | null;
  @ApiProperty({ nullable: true, example: 'The IBAN does not match the bank letter' }) decisionNote: string | null;
  @ApiProperty({ type: OnboardingPersonalDto }) personal: OnboardingPersonalDto;
  @ApiProperty({ type: OnboardingEmploymentDto }) employment: OnboardingEmploymentDto;
  @ApiProperty({
    type: OnboardingIdentityDto,
    nullable: true,
    description: 'Masked; null without Identity & bank → View',
  })
  identity: OnboardingIdentityDto | null;
  @ApiProperty({ type: [OnboardingEmergencyDto] }) emergency: OnboardingEmergencyDto[];
  @ApiProperty({ type: OnboardingExperienceDto }) experience: OnboardingExperienceDto;
  @ApiProperty({ type: [OnboardingEducationDto] }) education: OnboardingEducationDto[];
  @ApiProperty({ type: [OnboardingFamilyDto] }) family: OnboardingFamilyDto[];
  @ApiProperty({ type: OnboardingBankDto, nullable: true, description: 'Masked; null without Identity & bank → View' })
  bank: OnboardingBankDto | null;
  @ApiProperty({ type: OnboardingSalaryResponse, nullable: true, description: 'null without Salary → View' })
  salary: OnboardingSalaryResponse | null;
  @ApiProperty({ type: OnboardingDocumentsResponse }) documents: OnboardingDocumentsResponse;
  @ApiProperty({ type: OnboardingAssetsDto }) assets: OnboardingAssetsDto;
  @ApiProperty({ type: JoiningFormSummaryResponse, nullable: true, description: 'null = no joining form yet' })
  joiningForm: JoiningFormSummaryResponse | null;
  @ApiProperty({ type: [OnboardingEventResponse] }) history: OnboardingEventResponse[];
  @ApiProperty({ type: OnboardingViewerResponse }) viewer: OnboardingViewerResponse;
  @ApiProperty() createdAt: string;
}
