import { Injectable } from '@nestjs/common';
import type { AuditActor } from '../../../core/audit/audit.service.js';
import { AppError } from '../../../shared/errors/app-error.js';
import type { SubmitFeedbackDto } from '../api/dto/candidate-feedback-request.dto.js';
import { FeedbackLinkResponse } from '../api/dto/candidate-feedback-request.response.js';
import { checkAnswers, cleanRemarks, feedbackLinkWorks } from '../domain/candidate-feedback-request.js';
import {
  CandidateFeedbackRequestsRepository,
  type FeedbackLinkRecord,
} from '../infrastructure/candidate-feedback-requests.repository.js';
import { MailOutboxService } from './mail-outbox.service.js';
import { hashLinkToken, looksLikeLinkToken } from './offer-link.token.js';

/* The candidate's interview feedback page (Q28 B3, BR-HIR-061/062; security.md §5 "Feedback link"). No sign-in: the
   256-bit token is the key and only its hash is looked up. Every invalid link — unknown, replaced by a newer one,
   answered, skipped, expired, closed — is the same 404. Submit locks the request row and re-checks the link there, so
   a second submit or a race also gets the 404. Audited as "Candidate (feedback link)" with the IP. */

const CANDIDATE: AuditActor = { id: null, label: 'Candidate (feedback link)' };

const invalid = () =>
  new AppError(
    'feedback_link.invalid',
    'This feedback link is no longer active. It may have been used already, replaced or expired.',
    404,
  );

@Injectable()
export class CandidateFeedbackLinkService {
  constructor(
    private readonly requests: CandidateFeedbackRequestsRepository,
    private readonly mail: MailOutboxService,
  ) {}

  /** The page. Every open is audited; the first sets opened_at (HR see "opened"). */
  async open(token: unknown, ip?: string): Promise<FeedbackLinkResponse> {
    const r = await this.byToken(token);
    await this.requests.recordOpened(r, CANDIDATE, ip);
    return FeedbackLinkResponse.from(r);
  }

  /** BR-HIR-062: the answers, once. 400 feedback_link.invalid_answers with `details.questions`. */
  async submit(token: unknown, dto: SubmitFeedbackDto, ip?: string): Promise<void> {
    const r = await this.byToken(token);
    const hash = hashLinkToken(token as string);
    const remarks = cleanRemarks(dto.remarks);
    await this.requests.submit(
      r.id,
      (l) => {
        if (l.linkTokenHash !== hash || l.application.candidate.removedAt) throw invalid();
        if (!feedbackLinkWorks(l, l.interview.timezone)) throw invalid();
        return checkAnswers(l.version.questions, dto.answers);
      },
      remarks,
      CANDIDATE,
      ip,
    );
    // Answered: a waiting request email or reminder would ask again with a dead link.
    await this.mail.feedbackLinkClosed(r.application.id, r.id, CANDIDATE);
  }

  private async byToken(token: unknown): Promise<FeedbackLinkRecord> {
    if (!looksLikeLinkToken(token)) throw invalid();
    const r = await this.requests.findByLinkHash(hashLinkToken(token));
    if (!r || r.application.candidate.removedAt) throw invalid();
    if (!feedbackLinkWorks(r, r.interview.timezone)) throw invalid();
    return r;
  }
}
