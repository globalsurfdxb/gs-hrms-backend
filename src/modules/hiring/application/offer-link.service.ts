import { Injectable } from '@nestjs/common';
import type { AuditActor } from '../../../core/audit/audit.service.js';
import { AppError, conflict } from '../../../shared/errors/app-error.js';
import { dayOf, todayIn } from '../../../shared/time/calendar-day.js';
import type { AcceptOfferByLinkDto, DeclineOfferByLinkDto } from '../api/dto/offer-link.dto.js';
import { OfferLinkResponse } from '../api/dto/offer-link.response.js';
import {
  assertCanAnswerByLink,
  linkState,
  nameProblem,
  signaturePng,
  signedEvent,
  signedCopyOpen,
  type LinkState,
} from '../domain/offer-link.js';
import { OffersRepository, type OfferDetailRecord } from '../infrastructure/offers.repository.js';
import { hashLinkToken, looksLikeLinkToken } from './offer-link.token.js';
import { OffersService } from './offers.service.js';

/* The candidate's offer link (step 6b, BR-HIR-014, 034; security.md §5). No sign-in: the 256-bit token is the key, and
   only its hash is looked up. Every invalid link — unknown, withdrawn, mistyped — gives the same 404, so nothing can be
   learnt by guessing. Opening and downloading are recorded and audited; answers go through the same transaction as an
   answer recorded by HR (OffersService.answer). */

const CANDIDATE: AuditActor = { id: null, label: 'Candidate (offer link)' };

const invalid = () =>
  new AppError(
    'offer_link.invalid',
    'This offer link is not valid. It may have been withdrawn or mistyped — please contact the HR team.',
    404,
  );

interface Opened {
  o: OfferDetailRecord;
  state: LinkState;
  today: string;
}

@Injectable()
export class OfferLinkService {
  constructor(
    private readonly offers: OffersRepository,
    private readonly offerUseCases: OffersService,
  ) {}

  /** The offer page. The first open while the offer is out is recorded (HR sees "opened"). */
  async open(token: unknown, ip?: string): Promise<OfferLinkResponse> {
    const { o, state, today } = await this.byToken(token);
    if (state === 'OPEN') await this.offers.recordLinkActivity(o, 'viewed', CANDIDATE, ip);
    this.offerUseCases.warmUpPdf(); // only for a valid link: the candidate's download is next
    return OfferLinkResponse.from(o, state, today);
  }

  /** The letter PDF while the offer is open (unlocks the answer), or the signed copy after accepting on the link until
      the joining date (BR-HIR-034). Every download is audited. */
  async pdf(token: unknown, ip?: string): Promise<{ pdf: Buffer; fileName: string }> {
    const { o, state, today } = await this.byToken(token);
    const signed = o.signedAt !== null && o.signedName !== null;
    if (state === 'EXPIRED') {
      throw conflict('offer_link.expired', 'This offer has expired. Please contact the HR team for a fresh offer.');
    }
    if (state !== 'OPEN' && !signedCopyOpen(state, signed, dayOf(o.joiningDate), today)) {
      throw conflict('offer_link.no_copy', 'This link no longer gives the letter. Please ask the HR team for a copy.');
    }
    const out = await this.offerUseCases.letterFile(o, state === 'ACCEPTED');
    await this.offers.recordLinkActivity(o, 'downloaded', CANDIDATE, ip);
    return out;
  }

  /** BR-HIR-014: accept with the typed name and a signature (drawn, typed or uploaded — a PNG either way) — only an
      open offer whose letter was downloaded, on a job that is still open (D7). The signed name is the candidate's name
      as on file; how they signed goes into the history and the audit (left out by an older page = drawn). */
  async accept(token: unknown, dto: AcceptOfferByLinkDto, ip?: string): Promise<OfferLinkResponse> {
    const { o, state, today } = await this.byToken(token);
    assertCanAnswerByLink(state, o.downloadedAt !== null);
    const onFile = o.application.candidate.name.replace(/\s+/g, ' ').trim();
    const problem = nameProblem(dto.name, onFile);
    if (problem) throw new AppError('offer_link.name_mismatch', problem);
    const png = signaturePng(dto.signature);
    const method = dto.signatureMethod ?? 'DRAWN';
    const now = new Date();
    const saved = await this.offerUseCases.answer(
      o,
      'ACCEPTED',
      {
        data: { respondedVia: 'LINK', signedName: onFile, signature: new Uint8Array(png), signedAt: now },
        reason: null,
        event: signedEvent(onFile, method),
        audit: { via: 'LINK', signed: true, signatureMethod: method, signatureBytes: png.length },
        ip,
      },
      CANDIDATE,
    );
    return OfferLinkResponse.from(saved, 'ACCEPTED', today);
  }

  /** BR-HIR-014: decline with a reason — only an open offer whose letter was downloaded. */
  async decline(token: unknown, dto: DeclineOfferByLinkDto, ip?: string): Promise<OfferLinkResponse> {
    const { o, state, today } = await this.byToken(token);
    assertCanAnswerByLink(state, o.downloadedAt !== null);
    const reason = dto.reason.trim();
    if (!reason) throw new AppError('offer_link.reason_required', 'Tell us briefly why you are declining');
    const saved = await this.offerUseCases.answer(
      o,
      'DECLINED',
      {
        data: { respondedVia: 'LINK' },
        reason,
        event: 'Declined by the candidate on the offer link',
        audit: { via: 'LINK' },
        ip,
      },
      CANDIDATE,
    );
    return OfferLinkResponse.from(saved, 'DECLINED', today);
  }

  private async byToken(token: unknown): Promise<Opened> {
    if (!looksLikeLinkToken(token)) throw invalid();
    const o = await this.offers.findByLinkHash(hashLinkToken(token));
    if (!o?.letterHtml) throw invalid();
    const today = todayIn(o.location.timezone);
    const state = linkState(o.status, dayOf(o.expiryDate), today);
    if (!state) throw invalid();
    return { o, state, today };
  }
}
