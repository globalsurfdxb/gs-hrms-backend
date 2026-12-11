import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { wallClockIn } from '../../../../shared/time/wall-clock.js';
import { QUESTION_TYPES, type QuestionType } from '../../domain/candidate-feedback-form.js';
import {
  canResend,
  feedbackLinkLastDay,
  feedbackState,
  REMARKS_MAX,
  type FeedbackRequestState,
  type FeedbackRequestStatus,
} from '../../domain/candidate-feedback-request.js';
import { INTERVIEW_ROUNDS, type InterviewRound } from '../../domain/interview.rules.js';
import type {
  FeedbackLinkRecord,
  FeedbackRequestDetailRecord,
  FeedbackRequestRecord,
} from '../../infrastructure/candidate-feedback-requests.repository.js';
import { person, PersonRefResponse, RefResponse } from './common.response.js';
import { StageMailResponse } from './mail.response.js';

/* Candidate feedback requests (Q28 B3, BR-HIR-060…063) — built field by field. The answers and remarks are present only
   for full hiring access (BR-HIR-063): the fields are left out, never sent as null. */

const STATUSES = ['OPEN', 'ANSWERED', 'SKIPPED', 'CLOSED'] as const;
const STATES = ['WAITING', 'EXPIRED', 'ANSWERED', 'SKIPPED', 'CLOSED'] as const;

/** How a round reads to the candidate and to HR. */
export const ROUND_LABEL: Record<InterviewRound, string> = {
  SCREENING_CALL: 'Screening call',
  TECHNICAL: 'Technical interview',
  HR: 'HR interview',
  FINAL: 'Final round',
};

export class FeedbackRequestInterviewResponse {
  @ApiProperty() id: string;
  @ApiProperty({ enum: INTERVIEW_ROUNDS }) round: InterviewRound;
  @ApiProperty({ example: '2026-12-01', description: 'Local day at the location' }) date: string;
  @ApiProperty() startsAt: string;
}

export class FeedbackRequestJobResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'JOB-2026-014' }) code: string;
  @ApiProperty({ example: 'Network Engineer' }) title: string;
}

export class FeedbackRequestFormResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'Interview experience' }) name: string;
  @ApiProperty({ example: 1, description: 'The version the candidate was asked' }) version: number;
}

export class FeedbackAnswerResponse {
  @ApiProperty() questionId: string;
  @ApiProperty({ type: [String], description: 'The picked choices (ids of the asked version)' }) choiceIds: string[];
}

export class FeedbackRequestViewerResponse {
  @ApiProperty({ description: 'OPEN, Interviews → Edit and within 30 days of the interview (D6)' }) canResend: boolean;
  @ApiProperty({ description: 'OPEN and Interviews → Edit' }) canSkip: boolean;
  @ApiProperty({ description: 'Full hiring access: the answers and remarks are included (BR-HIR-063)' })
  canSeeAnswers: boolean;
}

export class CandidateFeedbackRequestResponse {
  @ApiProperty() id: string;
  @ApiProperty({ enum: STATUSES }) status: FeedbackRequestStatus;
  @ApiProperty({ enum: STATES, description: 'status, with an OPEN request past its last day shown as EXPIRED' })
  state: FeedbackRequestState;
  @ApiProperty({ type: FeedbackRequestInterviewResponse }) interview: FeedbackRequestInterviewResponse;
  @ApiProperty({ type: RefResponse, description: '"Removed candidate" once their data is removed' })
  candidate: RefResponse;
  @ApiProperty() applicationId: string;
  @ApiProperty({ type: FeedbackRequestJobResponse }) job: FeedbackRequestJobResponse;
  @ApiProperty({ type: FeedbackRequestFormResponse }) form: FeedbackRequestFormResponse;
  @ApiProperty({ description: 'When the current link was issued' }) linkIssuedAt: string;
  @ApiProperty({ type: String, nullable: true, example: '2026-12-15', description: 'While OPEN: the link’s last day' })
  linkLastDay: string | null;
  @ApiProperty({ example: 0 }) resendCount: number;
  @ApiProperty({ type: String, nullable: true }) openedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) submittedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) skippedAt: string | null;
  @ApiProperty({ type: PersonRefResponse, nullable: true }) skippedBy: PersonRefResponse | null;
  @ApiProperty({ description: 'The remarks were blanked (retention, BR-HIR-065)' }) remarksCleared: boolean;
  @ApiPropertyOptional({ type: [FeedbackAnswerResponse], description: 'Full hiring access only' })
  answers?: FeedbackAnswerResponse[];
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Full hiring access only; plain text' })
  remarks?: string | null;
  @ApiProperty({ type: FeedbackRequestViewerResponse }) viewer: FeedbackRequestViewerResponse;
  @ApiPropertyOptional({
    description:
      'Only in the response of the action that issued it (complete, resend): the candidate’s link — shown once, ' +
      'never stored. Give it to the candidate while email delivery is not live.',
    example: 'https://hrms.example.com/feedback/3q2-…',
  })
  linkUrl?: string;
  @ApiPropertyOptional({
    type: StageMailResponse,
    nullable: true,
    description:
      'Only on resend (BR-HIR-064): the feedback request email it made — a DRAFT to send / edit / skip while the rule ' +
      'is Ask, or one already queued; null when the rule is off',
  })
  mail?: StageMailResponse | null;

  static from(
    r: FeedbackRequestRecord,
    viewer: { canEdit: boolean; fullAccess: boolean },
    now = new Date(),
  ): CandidateFeedbackRequestResponse {
    const tz = r.interview.timezone;
    const open = r.status === 'OPEN';
    const answers = new Map<string, string[]>();
    for (const a of r.answers ?? []) answers.set(a.questionId, [...(answers.get(a.questionId) ?? []), a.choiceId]);
    return {
      id: r.id,
      status: r.status,
      state: feedbackState(r, tz, now),
      interview: {
        id: r.interview.id,
        round: r.interview.round,
        date: wallClockIn(r.interview.startsAt, tz).day,
        startsAt: r.interview.startsAt.toISOString(),
      },
      candidate: { id: r.application.candidate.id, name: r.application.candidate.name },
      applicationId: r.application.id,
      job: { id: r.application.job.id, code: r.application.job.code, title: r.application.job.requisition.title },
      form: { id: r.version.form.id, name: r.version.form.name, version: r.version.version },
      linkIssuedAt: r.linkIssuedAt.toISOString(),
      linkLastDay: open ? feedbackLinkLastDay(r.linkIssuedAt, tz) : null,
      resendCount: r.resendCount,
      openedAt: r.openedAt?.toISOString() ?? null,
      submittedAt: r.submittedAt?.toISOString() ?? null,
      skippedAt: r.skippedAt?.toISOString() ?? null,
      skippedBy: r.skippedBy ? person(r.skippedBy) : null,
      remarksCleared: r.remarksClearedAt !== null,
      ...(viewer.fullAccess && {
        answers: [...answers].map(([questionId, choiceIds]) => ({ questionId, choiceIds })),
        remarks: r.remarks ?? null,
      }),
      viewer: {
        canResend: viewer.canEdit && canResend(r, r.interview, now),
        canSkip: viewer.canEdit && open,
        canSeeAnswers: viewer.fullAccess,
      },
    };
  }
}

export class FeedbackChoiceTextResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'Very clear' }) text: string;
}

export class FeedbackAskedQuestionResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'How clear was the information you got before the interview?' }) text: string;
  @ApiProperty({ enum: QUESTION_TYPES }) type: QuestionType;
  @ApiProperty() required: boolean;
  @ApiProperty({ type: Number, nullable: true }) minPicks: number | null;
  @ApiProperty({ type: Number, nullable: true }) maxPicks: number | null;
  @ApiProperty({ type: [FeedbackChoiceTextResponse] }) choices: FeedbackChoiceTextResponse[];
}

export class FeedbackRemarksResponse {
  @ApiProperty({ example: 'Final remarks' }) label: string;
  @ApiProperty({ example: REMARKS_MAX }) maxLength: number;
}

const questionsOf = (qs: FeedbackLinkRecord['version']['questions']): FeedbackAskedQuestionResponse[] =>
  qs.map((q) => ({
    id: q.id,
    text: q.text,
    type: q.type,
    required: q.required,
    minPicks: q.minPicks,
    maxPicks: q.maxPicks,
    choices: q.choices.map((c) => ({ id: c.id, text: c.text })),
  }));

/** One request with the questions of the version asked, so the answers can be read against them. */
export class CandidateFeedbackRequestDetailResponse extends CandidateFeedbackRequestResponse {
  @ApiProperty({ type: [FeedbackAskedQuestionResponse] }) questions: FeedbackAskedQuestionResponse[];
  @ApiProperty({ type: FeedbackRemarksResponse }) remarksBox: FeedbackRemarksResponse;

  static fromDetail(
    r: FeedbackRequestDetailRecord,
    viewer: { canEdit: boolean; fullAccess: boolean },
  ): CandidateFeedbackRequestDetailResponse {
    return {
      ...CandidateFeedbackRequestResponse.from(r, viewer),
      questions: questionsOf(r.version.questions),
      remarksBox: { label: r.version.remarksLabel, maxLength: REMARKS_MAX },
    };
  }
}

export class CandidateFeedbackRequestListResponse {
  @ApiProperty({ type: [CandidateFeedbackRequestResponse] }) items: CandidateFeedbackRequestResponse[];
}

/** What the candidate's page shows (BR-HIR-061): no interviewer, panel, stage or personal data. */
export class FeedbackLinkResponse {
  @ApiProperty({ example: 'GS IT' }) company: string;
  @ApiProperty({ example: 'Network Engineer' }) jobTitle: string;
  @ApiProperty({ enum: INTERVIEW_ROUNDS }) round: InterviewRound;
  @ApiProperty({ example: 'Technical interview' }) roundLabel: string;
  @ApiProperty({ example: '2026-12-01', description: 'The interview’s local day' }) interviewDate: string;
  @ApiProperty({ example: '2026-12-15', description: 'The last day the link works' }) lastDay: string;
  @ApiProperty({ type: [FeedbackAskedQuestionResponse] }) questions: FeedbackAskedQuestionResponse[];
  @ApiProperty({ type: FeedbackRemarksResponse }) remarks: FeedbackRemarksResponse;

  static from(r: FeedbackLinkRecord): FeedbackLinkResponse {
    const tz = r.interview.timezone;
    return {
      company: r.application.job.requisition.company.name,
      jobTitle: r.application.job.requisition.title,
      round: r.interview.round,
      roundLabel: ROUND_LABEL[r.interview.round],
      interviewDate: wallClockIn(r.interview.startsAt, tz).day,
      lastDay: feedbackLinkLastDay(r.linkIssuedAt, tz),
      questions: questionsOf(r.version.questions),
      remarks: { label: r.version.remarksLabel, maxLength: REMARKS_MAX },
    };
  }
}

/** On completing an interview: the feedback request it made, with the link once (BR-HIR-060/061). */
export class InterviewFeedbackRequestResponse {
  @ApiProperty() id: string;
  @ApiProperty({ enum: STATUSES }) status: FeedbackRequestStatus;
  @ApiProperty({ example: 'https://hrms.example.com/feedback/3q2-…', description: 'Shown once, never stored' })
  linkUrl: string;
  @ApiProperty({ example: '2026-12-15' }) linkLastDay: string;
}
