import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { notFound } from '../../../shared/errors/app-error.js';
import { toCsv } from '../../../shared/security/csv.js';
import type { CandidateFeedbackResultsQuery } from '../api/dto/candidate-feedback-results.dto.js';
import { CandidateFeedbackSummaryResponse } from '../api/dto/candidate-feedback-results.response.js';
import {
  assertDateRange,
  feedbackCsv,
  feedbackSummary,
  inInterviewRange,
  type ResultRequest,
  type ResultVersion,
} from '../domain/candidate-feedback-results.js';
import type { HiringScope } from '../domain/job-scope.js';
import {
  CandidateFeedbackRequestsRepository,
  type FeedbackResultsFilter,
} from '../infrastructure/candidate-feedback-requests.repository.js';
import { assertFullHiringAccess, hiringScopeOf } from './hiring-access.js';

/* Candidate feedback results (Q28 B5, BR-HIR-063/066). Anonymous: no names, never the remarks; a version's counts are
   shown only from 3 answers. The summary and the CSV need Hiring reports and full hiring access (D4); a job's totals
   are for anyone who may see that job — full access, its recruiter or its hiring manager (D3) — and a 404 otherwise.
   The figures are worked out in domain/candidate-feedback-results.ts. */

@Injectable()
export class CandidateFeedbackResultsService {
  constructor(private readonly requests: CandidateFeedbackRequestsRepository) {}

  async summary(q: CandidateFeedbackResultsQuery, user: AuthUser): Promise<CandidateFeedbackSummaryResponse> {
    assertFullHiringAccess(user);
    const { requests, versions } = await this.facts(hiringScopeOf(user), q);
    return CandidateFeedbackSummaryResponse.from(feedbackSummary(requests, versions));
  }

  /** D3: the job's totals, for anyone who may see the job (BR-HIR-022) — the same 404 as the job otherwise. */
  async jobTotals(jobId: string, user: AuthUser): Promise<CandidateFeedbackSummaryResponse> {
    const scope = hiringScopeOf(user);
    if (!(await this.requests.jobVisible(jobId, scope))) throw notFound('job');
    const { requests, versions } = await this.facts(scope, { jobId });
    return CandidateFeedbackSummaryResponse.from(feedbackSummary(requests, versions));
  }

  /** BR-HIR-066: the CSV through csv.ts (no spreadsheet formulas), audited with its filters and row count. */
  async exportCsv(q: CandidateFeedbackResultsQuery, user: AuthUser, ip?: string): Promise<string> {
    assertFullHiringAccess(user);
    const { requests, versions } = await this.facts(hiringScopeOf(user), q);
    const { header, rows } = feedbackCsv(requests, versions);
    await this.requests.recordExport(actorOf(user), filtersOf(q), rows.length, ip);
    return toCsv(header, rows);
  }

  private async facts(scope: HiringScope, q: FeedbackResultsFilter) {
    assertDateRange(q.from, q.to);
    const rows = await this.requests.results(scope, filtersOf(q));
    const requests: ResultRequest[] = rows
      .filter((r) => inInterviewRange(r.interview.startsAt, r.interview.timezone, q.from, q.to))
      .map((r) => ({
        status: r.status,
        versionId: r.versionId,
        submittedAt: r.submittedAt,
        interview: r.interview,
        job: { code: r.application.job.code, locationId: r.application.job.requisition.locationId },
        answers: r.answers,
      }));
    const versions: ResultVersion[] = await this.requests.resultVersions([
      ...new Set(requests.map((r) => r.versionId)),
    ]);
    return { requests, versions };
  }
}

/** Only the known filters — never anything else from the query into the audit row. */
const filtersOf = (q: FeedbackResultsFilter): FeedbackResultsFilter => ({
  ...(q.jobId && { jobId: q.jobId }),
  ...(q.locationId && { locationId: q.locationId }),
  ...(q.recruiterId && { recruiterId: q.recruiterId }),
  ...(q.formId && { formId: q.formId }),
  ...(q.from && { from: q.from }),
  ...(q.to && { to: q.to }),
});
