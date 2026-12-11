import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { actorOf, SYSTEM_ACTOR, type AuditActor } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { JobsService } from '../../../core/jobs/jobs.service.js';
import type { Env } from '../../../config/env.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { notFound } from '../../../shared/errors/app-error.js';
import type { ListFeedbackRequestsQuery } from '../api/dto/candidate-feedback-request.dto.js';
import {
  CandidateFeedbackRequestDetailResponse,
  type CandidateFeedbackRequestListResponse,
  type InterviewFeedbackRequestResponse,
} from '../api/dto/candidate-feedback-request.response.js';
import { assertCanResend, assertCanSkip, feedbackLinkLastDay } from '../domain/candidate-feedback-request.js';
import { retentionCutoff } from '../domain/candidate-retention.js';
import { CandidateFeedbackRequestsRepository } from '../infrastructure/candidate-feedback-requests.repository.js';
import { hasFullHiringAccess, hiringScopeOf } from './hiring-access.js';
import { CandidateFeedbackRequestResponse } from '../api/dto/candidate-feedback-request.response.js';
import { feedbackLinkUrl, hashLinkToken, newLinkToken } from './offer-link.token.js';

/* Candidate feedback requests for HR (Q28 B3, BR-HIR-060…063, 065). The candidate's review of their interview — never
   the interviewer's scorecard (Q5). Reads: Candidates → View, scoped to the caller's jobs (BR-HIR-022); the answers and
   remarks only with full hiring access (BR-HIR-063). Resend and skip: Interviews → Edit, scoped. A link is shown once, in
   the response of the action that issued it; only its hash is kept. Emails come in B4. */

export const FEEDBACK_REMARKS_QUEUE = 'hiring.candidate-feedback.remarks';

@Injectable()
export class CandidateFeedbackRequestsService implements OnModuleInit {
  private readonly log = new Logger(CandidateFeedbackRequestsService.name);

  constructor(
    private readonly requests: CandidateFeedbackRequestsRepository,
    private readonly config: ConfigService<Env, true>,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register(FEEDBACK_REMARKS_QUEUE, () => this.clearOldRemarks().then(() => undefined), { retryLimit: 2 });
    this.jobs.scheduleDaily(FEEDBACK_REMARKS_QUEUE, '55 3 * * *');
  }

  async list(query: ListFeedbackRequestsQuery, user: AuthUser): Promise<CandidateFeedbackRequestListResponse> {
    const viewer = viewerOf(user);
    const items = await this.requests.list(hiringScopeOf(user), query, viewer.fullAccess);
    return { items: items.map((r) => CandidateFeedbackRequestResponse.from(r, viewer)) };
  }

  async get(id: string, user: AuthUser): Promise<CandidateFeedbackRequestDetailResponse> {
    return this.detail(id, user);
  }

  /** BR-HIR-061 / D6: a new link (the old one stops); OPEN only, until 30 days after the interview. */
  async resend(id: string, user: AuthUser): Promise<CandidateFeedbackRequestDetailResponse> {
    const before = await this.found(id, user);
    assertCanResend(before, before.interview);
    const token = newLinkToken();
    await this.requests.resend(id, hashLinkToken(token), (r) => assertCanResend(r, r.interview), actorOf(user));
    return { ...(await this.detail(id, user)), linkUrl: this.linkUrl(token) };
  }

  /** HR stop asking: the link ends (BR-HIR-061). */
  async skip(id: string, user: AuthUser): Promise<CandidateFeedbackRequestDetailResponse> {
    const before = await this.found(id, user);
    assertCanSkip(before);
    await this.requests.skip(id, assertCanSkip, actorOf(user));
    return this.detail(id, user);
  }

  /** BR-HIR-060, inside the interview's completing transaction (InterviewsService.complete): the request, if the job
      asks for one, and its link — returned once. */
  async onComplete(
    tx: Prisma.TransactionClient,
    interviewId: string,
    actor: AuditActor,
  ): Promise<InterviewFeedbackRequestResponse | null> {
    const token = newLinkToken();
    const made = await this.requests.createOnComplete(tx, interviewId, hashLinkToken(token), actor);
    if (!made) return null;
    return {
      id: made.id,
      status: 'OPEN',
      linkUrl: this.linkUrl(token),
      linkLastDay: feedbackLinkLastDay(made.linkIssuedAt, made.timezone),
    };
  }

  /** D8 / BR-HIR-065: the daily job — remarks blanked 12 months after they were submitted; the choices stay. */
  async clearOldRemarks(now = new Date()): Promise<number> {
    const cleared = await this.requests.clearRemarks(retentionCutoff(now), SYSTEM_ACTOR);
    if (cleared) this.log.log({ requests: cleared }, 'Candidate feedback remarks cleared (12 months after submission)');
    return cleared;
  }

  /* ---------------------------------------------------------------- helpers */

  private async found(id: string, user: AuthUser) {
    const r = await this.requests.findVisible(id, hiringScopeOf(user), false);
    if (!r) throw notFound('candidate_feedback');
    return r;
  }

  private async detail(id: string, user: AuthUser): Promise<CandidateFeedbackRequestDetailResponse> {
    const viewer = viewerOf(user);
    const r = await this.requests.findVisible(id, hiringScopeOf(user), viewer.fullAccess);
    if (!r) throw notFound('candidate_feedback');
    return CandidateFeedbackRequestDetailResponse.fromDetail(r, viewer);
  }

  private linkUrl(token: string): string {
    return feedbackLinkUrl(this.config.get('APP_ORIGIN', { infer: true }), token);
  }
}

const viewerOf = (user: AuthUser) => ({
  canEdit: hasPermission(user.permissions, PERMISSIONS.hiring.interviews, 'edit'),
  fullAccess: hasFullHiringAccess(user),
});
