import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { dayOf } from '../../../../shared/time/calendar-day.js';
import { indiaBreakup } from '../../domain/india-breakup.js';
import { OFFER_STATUSES } from '../../domain/offer.rules.js';
import type { OfferDetailRecord, OfferRecord } from '../../infrastructure/offers.repository.js';
import { MoneyResponse, PersonRefResponse, person, RefResponse } from './common.response.js';
import { StageMailResponse } from './mail.response.js';

/* Explicit response shapes for offers (step 5). Enums are returned as stored (UPPER_SNAKE). Salary — the lines, the
   total, the over-budget flag and the India breakup — is OMITTED (not nulled) for callers without salary access
   (spec §6, Q8). The list carries only the package total; the lines and the letter come with the detail. Both reads
   are audited when they return salary. */

export const OFFER_ACTIONS = [
  'PREPARE_LETTER',
  'SEND',
  'WITHDRAW_LINK',
  'RECORD_RESPONSE',
  'WITHDRAW_ACCEPTANCE',
  'EXTEND',
] as const;
export type OfferAction = (typeof OFFER_ACTIONS)[number];

export class OfferLineResponse {
  @ApiProperty({ example: 'Basic' }) label: string;
  @ApiProperty({ example: '9000.00', description: 'Decimal as a string' }) amount: string;
}

export class OfferJobResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'JOB-0001' }) code: string;
  @ApiProperty({ example: 'Network Engineer' }) title: string;
}

export class OfferApplicationResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'OFFER' }) stage: string;
  @ApiProperty({ type: String, nullable: true, example: null }) exit: string | null;
}

export class OfferViewerResponse {
  @ApiProperty({
    enum: OFFER_ACTIONS,
    isArray: true,
    description: 'The buttons to show: allowed by status and the caller’s Offers → Edit permission',
  })
  actions: OfferAction[];
  @ApiProperty({ description: 'Salary fields are included' }) canSeeSalary: boolean;
}

export class OfferLinkStatusResponse {
  @ApiProperty({ description: 'The candidate’s link works (SENT, or answered — then it shows the outcome)' })
  active: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'When the current link was issued (send / send again)' })
  issuedAt: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'First time the candidate opened the letter' })
  viewedAt: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'First time the candidate downloaded the letter' })
  downloadedAt: string | null;
}

export class OfferSignedResponse {
  @ApiProperty({ example: 'Hamza Farouk', description: 'The candidate’s name as on file (the typed name matched it)' })
  name: string;
  @ApiProperty() at: string;
}

export class OfferResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'OFF-0001' }) code: string;
  @ApiProperty({ enum: OFFER_STATUSES }) status: (typeof OFFER_STATUSES)[number];
  @ApiProperty({ type: RefResponse, description: 'The candidate (id and name)' }) candidate: RefResponse;
  @ApiProperty({ type: OfferJobResponse }) job: OfferJobResponse;
  @ApiProperty({ type: OfferApplicationResponse }) application: OfferApplicationResponse;
  @ApiProperty({ type: RefResponse, description: 'The issuing company' }) company: RefResponse;
  @ApiProperty({ type: RefResponse, description: 'id is the location id, e.g. Dubai' }) location: RefResponse;
  @ApiProperty({ example: 'AED' }) currency: string;
  @ApiProperty({ enum: ['MONTH', 'YEAR'], description: 'UAE amounts are per month, India per year (CTC)' })
  payPeriod: 'MONTH' | 'YEAR';
  @ApiPropertyOptional({ type: MoneyResponse, description: 'Only with salary access' }) total?: MoneyResponse;
  @ApiPropertyOptional({ description: 'Above the requisition’s maximum budget (a flag, Q1). Only with salary access' })
  overBudget?: boolean;
  @ApiProperty({ example: '2027-01-04' }) joiningDate: string;
  @ApiProperty({ example: 6 }) probationMonths: number;
  @ApiProperty({ example: '2026-12-10' }) expiryDate: string;
  @ApiProperty({ description: 'The expiry date has passed in the location’s timezone' }) expired: boolean;
  @ApiProperty({ description: 'A letter has been prepared' }) letterPrepared: boolean;
  @ApiProperty({ type: String, nullable: true }) letterAt: string | null;
  @ApiProperty({ type: String, nullable: true }) sentAt: string | null;
  @ApiProperty({ type: PersonRefResponse, nullable: true }) sentBy: PersonRefResponse | null;
  @ApiProperty({ type: OfferLinkStatusResponse, description: 'The candidate’s link (step 6b)' })
  link: OfferLinkStatusResponse;
  @ApiProperty({
    type: OfferSignedResponse,
    nullable: true,
    description: 'E-signature when the candidate accepted on the link (BR-HIR-014)',
  })
  signed: OfferSignedResponse | null;
  @ApiProperty({ type: String, nullable: true }) respondedAt: string | null;
  @ApiProperty({ enum: ['LINK', 'HR'], nullable: true, description: 'LINK = the candidate; HR = recorded by HR' })
  respondedVia: 'LINK' | 'HR' | null;
  @ApiProperty({ type: String, nullable: true }) responseNote: string | null;
  @ApiProperty({ type: String, nullable: true }) declineReason: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Set once onboarding creates the employee (step 9)' })
  employeeId: string | null;
  @ApiProperty({
    type: PersonRefResponse,
    nullable: true,
    description:
      'The employee onboarding created from this offer (step 9b, BR-HIR-018), whatever their status — for the "Hired as" link',
  })
  employee: PersonRefResponse | null;
  @ApiProperty({ type: PersonRefResponse }) createdBy: PersonRefResponse;
  @ApiProperty() createdAt: string;
  @ApiProperty() updatedAt: string;
  @ApiProperty({ type: OfferViewerResponse }) viewer: OfferViewerResponse;

  static from(this: void, o: OfferRecord, v: { canEdit: boolean; canSeeSalary: boolean; today: string }) {
    const a = o.application;
    const r: OfferResponse = {
      id: o.id,
      code: o.code,
      status: o.status,
      candidate: { id: a.candidate.id, name: a.candidate.name },
      job: { id: a.job.id, code: a.job.code, title: a.job.requisition.title },
      application: { id: a.id, stage: a.stage, exit: a.exit },
      company: { id: o.company.id, name: o.company.name },
      location: { id: o.location.id, name: o.location.name },
      currency: o.currency,
      payPeriod: o.location.template === 'INDIA' ? 'YEAR' : 'MONTH',
      joiningDate: dayOf(o.joiningDate),
      probationMonths: o.probationMonths,
      expiryDate: dayOf(o.expiryDate),
      expired: o.status === 'EXPIRED' || dayOf(o.expiryDate) < v.today,
      letterPrepared: o.letterAt !== null,
      letterAt: o.letterAt?.toISOString() ?? null,
      sentAt: o.sentAt?.toISOString() ?? null,
      sentBy: o.sentBy ? person(o.sentBy) : null,
      link: {
        active: o.linkIssuedAt !== null,
        issuedAt: o.linkIssuedAt?.toISOString() ?? null,
        viewedAt: o.viewedAt?.toISOString() ?? null,
        downloadedAt: o.downloadedAt?.toISOString() ?? null,
      },
      signed: o.signedName && o.signedAt ? { name: o.signedName, at: o.signedAt.toISOString() } : null,
      respondedAt: o.respondedAt?.toISOString() ?? null,
      respondedVia: o.respondedVia,
      responseNote: o.responseNote,
      declineReason: o.declineReason,
      employeeId: o.employeeId,
      employee: o.employee ? person(o.employee) : null,
      createdBy: person(o.createdBy),
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
      viewer: { actions: v.canEdit ? actionsOf(o) : [], canSeeSalary: v.canSeeSalary },
    };
    if (v.canSeeSalary) {
      r.total = { amount: o.total.toFixed(2), currency: o.currency };
      r.overBudget = o.overBudget;
    }
    return r;
  }
}

/** The buttons the Offers screens show per status (frontend offers page and OfferLetterDrawer). */
export function actionsOf(o: {
  status: string;
  letterAt: Date | null;
  letterEdited: boolean;
  employeeId: string | null;
}): OfferAction[] {
  // BR-HIR-052: extend prepares the letter again, so not over a letter HR edited by hand.
  const extend: OfferAction[] = o.letterEdited ? [] : ['EXTEND'];
  switch (o.status) {
    case 'DRAFT':
      return o.letterAt ? ['PREPARE_LETTER', 'SEND'] : ['PREPARE_LETTER'];
    case 'SENT':
      return ['SEND', 'WITHDRAW_LINK', 'RECORD_RESPONSE', ...extend];
    case 'EXPIRED':
      // BR-HIR-050/052: extend (re-issue with a new date), withdraw the link, or record a late answer (Q6).
      return [...extend, 'WITHDRAW_LINK', 'RECORD_RESPONSE'];
    case 'ACCEPTED':
      return o.employeeId ? [] : ['WITHDRAW_ACCEPTANCE'];
    default:
      return [];
  }
}

export class OfferEventResponse {
  @ApiProperty() id: string;
  @ApiProperty() at: string;
  @ApiProperty({ example: 'HR Manager' }) by: string;
  @ApiProperty({ example: 'Letter prepared by HR Manager' }) text: string;
}

export class IndiaBreakupResponse {
  @ApiProperty({ example: '30000.00' }) basic: string;
  @ApiProperty({ example: '12000.00' }) hra: string;
  @ApiProperty({ example: '18000.00' }) other: string;
  @ApiProperty({ example: '60000.00' }) gross: string;
  @ApiProperty({ example: '1800.00', description: '12% of Basic, at most INR 1,800' }) epf: string;
  @ApiProperty({ example: '208.33', description: 'Kerala, by half-yearly slab' }) professionalTax: string;
  @ApiProperty({ example: '57991.67' }) takeHome: string;
  @ApiProperty({ example: '1800.00' }) employerPf: string;
  @ApiProperty({ example: '61800.00' }) ctcExGratuity: string;
  @ApiProperty({ example: '1442.31', description: '15/26 of a month’s Basic, per month' }) gratuity: string;
  @ApiProperty({ example: '63242.31', description: 'Total monthly cost to company' }) ctc: string;
}

export class OfferSignatoryResponse {
  @ApiProperty({ example: 'Muneer' }) name: string;
  @ApiProperty({ example: 'General Manager' }) title: string;
}

export class OfferDetailResponse extends OfferResponse {
  @ApiPropertyOptional({
    type: [OfferLineResponse],
    description: 'The salary lines, in order. Only with salary access, and only on the detail (not in the list)',
  })
  lines?: OfferLineResponse[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The prepared letter body (HTML rendered by the server; add the letterhead to show it)',
  })
  letterHtml: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'BUILT_IN:UAE',
    description: 'Which template made the letter: BUILT_IN:<country> or TEMPLATE:<version id>',
  })
  letterTemplate: string | null;
  @ApiProperty({ description: 'HR changed the merged letter for this candidate (step 6a)' }) letterEdited: boolean;
  @ApiProperty({
    type: OfferSignatoryResponse,
    nullable: true,
    description: 'Who signs, as printed when the letter was prepared',
  })
  letterSignatory: OfferSignatoryResponse | null;
  @ApiProperty({ type: [OfferEventResponse], description: 'Timeline, oldest first' }) events: OfferEventResponse[];
  @ApiPropertyOptional({
    type: IndiaBreakupResponse,
    description: 'Monthly India breakup (BR-HIR-016); INR offers with salary access only',
  })
  indiaBreakup?: IndiaBreakupResponse;

  static fromDetail(
    this: void,
    o: OfferDetailRecord,
    v: { canEdit: boolean; canSeeSalary: boolean; today: string },
  ): OfferDetailResponse {
    const r: OfferDetailResponse = {
      ...OfferResponse.from(o, v),
      // The letter carries the salary table: only with salary access.
      letterHtml: v.canSeeSalary ? o.letterHtml : null,
      letterTemplate: o.letterTemplate,
      letterEdited: o.letterEdited,
      letterSignatory:
        o.letterSignatoryName && o.letterSignatoryTitle
          ? { name: o.letterSignatoryName, title: o.letterSignatoryTitle }
          : null,
      events: o.events.map((e) => ({ id: e.id, at: e.at.toISOString(), by: e.actorLabel, text: e.text })),
    };
    if (v.canSeeSalary) r.lines = o.lines.map((l) => ({ label: l.label, amount: l.amount.toFixed(2) }));
    if (v.canSeeSalary && o.location.template === 'INDIA') {
      const b = indiaBreakup(o.lines.map((l) => ({ label: l.label, amount: Number(l.amount) })));
      r.indiaBreakup = Object.fromEntries(
        Object.entries(b).map(([k, n]) => [k, n.toFixed(2)]),
      ) as unknown as IndiaBreakupResponse;
    }
    return r;
  }
}

/** Send / send again (BR-HIR-034): the offer plus the candidate's link — shown this once, only its hash is kept. */
export class OfferSentResponse extends OfferDetailResponse {
  @ApiProperty({
    example: 'https://hrms.example.com/offer/respond/3q2-7wJ_uV0aY9Qb1x4kZcR8tLmN5pOe6sDf0gHiJkA',
    description:
      'The candidate’s private link, shown only in this response. The Offer sent stage email carries it (see mail); ' +
      'with that email off, copy it into your own email. Sending again issues a new link; the earlier one stops ' +
      'working and offer emails still waiting are skipped.',
  })
  linkUrl: string;

  @ApiProperty({
    type: StageMailResponse,
    nullable: true,
    description: 'The Offer sent email (step 8c): a DRAFT to send / edit / skip, or one already queued; null when off',
  })
  mail: StageMailResponse | null;

  static fromSent(
    this: void,
    detail: OfferDetailResponse,
    linkUrl: string,
    mail: StageMailResponse | null,
  ): OfferSentResponse {
    return { ...detail, linkUrl, mail };
  }
}

export class OfferListResponse {
  @ApiProperty({ type: [OfferResponse] }) items: OfferResponse[];
  @ApiProperty({ example: 12 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 50 }) pageSize: number;
}

export class OfferSummaryResponse {
  @ApiProperty({ example: 8 }) total: number;
  @ApiProperty({ example: 2, description: 'Awaiting reply (SENT)' }) sent: number;
  @ApiProperty({ example: 1, description: 'Expired without an answer (EXPIRED, BR-HIR-050)' }) expired: number;
  @ApiProperty({ example: 3 }) accepted: number;
  @ApiProperty({ example: 1, description: 'Accepted, no employee yet (ready for onboarding)' })
  acceptedNotOnboarded: number;
  @ApiProperty({ example: 4, description: 'Candidates at the Offer stage, in the pipeline, without an offer' })
  waitingForOffer: number;
}
