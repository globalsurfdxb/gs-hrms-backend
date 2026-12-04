import { ApiProperty } from '@nestjs/swagger';
import { dayOf } from '../../../../shared/time/calendar-day.js';
import { signedCopyOpen, type LinkState } from '../../domain/offer-link.js';
import type { OfferDetailRecord } from '../../infrastructure/offers.repository.js';

/* What the candidate's offer page shows (step 6b, frontend app/offer/respond/[token]). Built field by field: the
   candidate sees their own offer — role, dates and, while it is open, the letter (which carries their salary). Never
   HR notes, the timeline, other candidates, budget or who prepared it. */

export const LINK_STATES = ['OPEN', 'EXPIRED', 'ACCEPTED', 'DECLINED'] as const;

export class OfferLinkJobResponse {
  @ApiProperty({ example: 'Network Engineer' }) title: string;
  @ApiProperty({ example: 'Network Engineering' }) department: string;
}

export class OfferLinkLocationResponse {
  @ApiProperty({ example: 'Dubai' }) city: string;
  @ApiProperty({ enum: ['UAE', 'INDIA'] }) country: 'UAE' | 'INDIA';
}

export class OfferLinkResponse {
  @ApiProperty({
    enum: LINK_STATES,
    description:
      'OPEN: read, download, then accept or decline. EXPIRED: past the expiry date (location timezone) — contact HR. ' +
      'ACCEPTED / DECLINED: the outcome only',
  })
  state: LinkState;
  @ApiProperty({ example: 'OFF-0001', description: 'To mention when writing to HR' }) code: string;
  @ApiProperty({ example: 'Hamza' }) firstName: string;
  @ApiProperty({ example: 'Global Surf IT LLC', description: 'The issuing company' }) company: string;
  @ApiProperty({ type: OfferLinkJobResponse }) job: OfferLinkJobResponse;
  @ApiProperty({ type: OfferLinkLocationResponse }) location: OfferLinkLocationResponse;
  @ApiProperty({ example: '2027-01-04' }) joiningDate: string;
  @ApiProperty({ example: '2026-12-10' }) expiryDate: string;
  @ApiProperty({ example: 6 }) probationMonths: number;
  @ApiProperty({ description: 'The letter was downloaded on this link — the answer is unlocked' }) downloaded: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The letter body (sanitised HTML; letterhead and footer are added by the PDF). Only while OPEN',
  })
  letterHtml: string | null;
  @ApiProperty({ type: String, nullable: true }) respondedAt: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'ACCEPTED on the link: the name it was signed with' })
  signedName: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '2027-01-04',
    description: 'ACCEPTED on the link: the signed PDF can be downloaded from the link until this date (BR-HIR-034)',
  })
  signedCopyUntil: string | null;

  static from(this: void, o: OfferDetailRecord, state: LinkState, today: string): OfferLinkResponse {
    const joining = dayOf(o.joiningDate);
    const signed = o.signedAt !== null && o.signedName !== null;
    const req = o.application.job.requisition;
    return {
      state,
      code: o.code,
      firstName: o.application.candidate.name.trim().split(/\s+/)[0] ?? '',
      company: o.company.name,
      job: { title: req.title, department: req.department.name },
      location: { city: o.location.city, country: o.location.template === 'INDIA' ? 'INDIA' : 'UAE' },
      joiningDate: joining,
      expiryDate: dayOf(o.expiryDate),
      probationMonths: o.probationMonths,
      downloaded: o.downloadedAt !== null,
      letterHtml: state === 'OPEN' ? o.letterHtml : null,
      respondedAt: state === 'ACCEPTED' || state === 'DECLINED' ? (o.respondedAt?.toISOString() ?? null) : null,
      signedName: state === 'ACCEPTED' && signed ? o.signedName : null,
      signedCopyUntil: signedCopyOpen(state, signed, joining, today) ? joining : null,
    };
  }
}
