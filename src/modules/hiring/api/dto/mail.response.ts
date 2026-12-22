import { ApiProperty } from '@nestjs/swagger';
import { ATTACHMENT_OPTIONS, RULE_KEYS, RULE_MODES, TEMPLATE_CATEGORIES } from '../../domain/mail-templates.js';
import { MAIL_STATUSES, MAIL_TRIGGERS } from './mail.dto.js';
import { PersonRefResponse, RefResponse } from './common.response.js';

/* Response shapes for candidate email (step 8b). Built field by field in the services. */

export class MailFieldResponse {
  @ApiProperty({ example: 'candidate.firstName' }) key: string;
  @ApiProperty({ example: 'Candidate first name' }) label: string;
  @ApiProperty({ example: 'Hamza', description: 'What a preview shows' }) sample: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '[offer link]',
    description: 'A private link: shown as this marker in the log, the real address only in the email',
  })
  marker: string | null;
}

export class MailTemplateResponse {
  @ApiProperty({ example: 'tpl-offer' }) id: string;
  @ApiProperty({ description: 'Built in: can be edited and reset, never deleted' }) builtIn: boolean;
  @ApiProperty({ description: 'A built-in someone changed (Reset brings back the default text)' }) edited: boolean;
  @ApiProperty({ example: 'Offer letter' }) name: string;
  @ApiProperty({ enum: TEMPLATE_CATEGORIES }) category: string;
  @ApiProperty({ example: 'Your offer: {{job.title}} at {{company.name}}' }) subject: string;
  @ApiProperty({ description: 'Plain text with {{fields}}' }) body: string;
  @ApiProperty({ type: RefResponse, nullable: true, description: 'null = every location' })
  location: RefResponse | null;
  @ApiProperty({ enum: ATTACHMENT_OPTIONS, isArray: true }) attachments: string[];
  @ApiProperty({ enum: RULE_KEYS, isArray: true, description: 'Stage emails that send it (not off)' })
  usedBy: string[];
  @ApiProperty({ type: String, nullable: true }) updatedAt: string | null;
  @ApiProperty({ type: PersonRefResponse, nullable: true }) updatedBy: PersonRefResponse | null;
}

export class MailTemplateListResponse {
  @ApiProperty({ type: [MailTemplateResponse] }) templates: MailTemplateResponse[];
  @ApiProperty({ type: [MailFieldResponse] }) fields: MailFieldResponse[];
  @ApiProperty({ enum: TEMPLATE_CATEGORIES, isArray: true }) categories: string[];
  @ApiProperty({ enum: ATTACHMENT_OPTIONS, isArray: true }) attachmentOptions: string[];
}

export class MailPreviewResponse {
  @ApiProperty({ example: 'Your offer: Network Engineer at Global Surf IT' }) subject: string;
  @ApiProperty({ description: 'The plain-text email, filled with sample values and the signature' }) text: string;
  @ApiProperty({ description: 'The email’s HTML as it would be sent' }) html: string;
  @ApiProperty({ type: [String], description: 'Fields the system cannot fill — saving is refused' })
  unknownFields: string[];
}

export class MailRuleResponse {
  @ApiProperty({ enum: RULE_KEYS }) key: string;
  @ApiProperty({ example: 'Offer sent' }) label: string;
  @ApiProperty({ example: 'When an offer is marked as sent' }) when: string;
  @ApiProperty({ enum: RULE_MODES }) mode: string;
  @ApiProperty({ type: RefResponse, nullable: true }) template: RefResponse | null;
  @ApiProperty({ type: [String], description: 'The template needs values this event does not have' })
  warnings: string[];
  @ApiProperty({ type: String, nullable: true }) updatedAt: string | null;
  @ApiProperty({ type: PersonRefResponse, nullable: true }) updatedBy: PersonRefResponse | null;
}

export class MailSendingResponse {
  @ApiProperty({ description: 'A mail account is set up on the server; false = emails wait and then fail' })
  configured: boolean;
  @ApiProperty({ enum: ['SMTP', 'NONE'], description: 'Microsoft Graph (Outlook) comes later' }) transport: string;
  @ApiProperty({ description: 'Teams meeting links are created (not yet: needs Microsoft Graph)' })
  teamsLinks: boolean;
}

export class MailSettingsResponse {
  @ApiProperty({ example: 'Global Surf IT Careers' }) fromName: string;
  @ApiProperty({ example: 'careers@globalsurf.ae' }) fromAddress: string;
  @ApiProperty({ example: '' }) signature: string;
  @ApiProperty({ description: 'False = never saved; these are the defaults' }) saved: boolean;
  @ApiProperty({ type: String, nullable: true }) updatedAt: string | null;
  @ApiProperty({ type: PersonRefResponse, nullable: true }) updatedBy: PersonRefResponse | null;
  @ApiProperty({ type: MailSendingResponse }) sending: MailSendingResponse;
}

export class MailAddressResponse {
  @ApiProperty({ example: 'Priya Nair' }) name: string;
  @ApiProperty({ example: 'priya.nair@example.com' }) address: string;
}

export class MailApplicationRefResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'JOB-0012' }) jobCode: string;
  @ApiProperty({ example: 'Network Engineer' }) jobTitle: string;
}

export class MailActorResponse {
  @ApiProperty({ type: String, nullable: true, description: 'null = the system' }) id: string | null;
  @ApiProperty({ example: 'Aslima' }) name: string;
}

export class MailMessageResponse {
  @ApiProperty() id: string;
  @ApiProperty({ type: RefResponse }) candidate: RefResponse;
  @ApiProperty({ type: MailApplicationRefResponse, nullable: true }) application: MailApplicationRefResponse | null;
  @ApiProperty({ type: RefResponse, nullable: true, description: 'null = written by hand' })
  template: RefResponse | null;
  @ApiProperty({ enum: MAIL_TRIGGERS }) trigger: string;
  @ApiProperty({
    enum: MAIL_STATUSES,
    description: 'DRAFT waits for HR (send / edit / skip); QUEUED is being sent; FAILED can be sent again',
  })
  status: string;
  @ApiProperty({ type: MailAddressResponse }) from: MailAddressResponse;
  @ApiProperty({ type: MailAddressResponse }) to: MailAddressResponse;
  @ApiProperty({ type: [String] }) cc: string[];
  @ApiProperty({ type: [String] }) bcc: string[];
  @ApiProperty() subject: string;
  @ApiProperty({ description: 'Plain text; private links show as markers such as [offer link]' }) body: string;
  @ApiProperty({ type: [String], description: 'Fields the template could not fill (a draft with any cannot be sent)' })
  missing: string[];
  @ApiProperty({ example: 0 }) attempts: number;
  @ApiProperty({ type: String, nullable: true, example: 'mail.send_failed' }) errorCode: string | null;
  @ApiProperty({ type: MailActorResponse }) createdBy: MailActorResponse;
  @ApiProperty() createdAt: string;
  @ApiProperty({ type: PersonRefResponse, nullable: true, description: 'Who sent or skipped the draft' })
  decidedBy: PersonRefResponse | null;
  @ApiProperty({ type: String, nullable: true }) sentAt: string | null;
  @ApiProperty() updatedAt: string;
}

export class MailMessageListResponse {
  @ApiProperty({ type: [MailMessageResponse] }) items: MailMessageResponse[];
  @ApiProperty({ example: 120 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 50 }) pageSize: number;
}

/** The email a hiring action made (step 8c): a DRAFT for the screen to offer Send / Edit / Skip, or one already
    queued / sent. Absent or null = no email (the stage email is off, or it could not be made). */
export class StageMailResponse {
  @ApiProperty({ example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a10', description: 'GET /hiring/mail/messages/:id' })
  id: string;
  @ApiProperty({ enum: [...RULE_KEYS, 'JOINING_FORM'], description: 'The rule, or JOINING_FORM (onboarding O2 B2)' })
  key: string;
  @ApiProperty({ enum: MAIL_STATUSES }) status: string;
  @ApiProperty({ type: [String], description: 'Fields it could not fill — HR writes them before sending' })
  missing: string[];
}

export class MailMessagesResponse {
  @ApiProperty({ type: [MailMessageResponse] }) items: MailMessageResponse[];
}

export class MailOutboxResponse {
  @ApiProperty({ type: [MailMessageResponse], description: 'The oldest waiting emails, at most 200' })
  items: MailMessageResponse[];
  @ApiProperty({
    example: 3,
    description: 'All emails waiting in the caller’s scope; more than items.length = not all shown',
  })
  total: number;
}
