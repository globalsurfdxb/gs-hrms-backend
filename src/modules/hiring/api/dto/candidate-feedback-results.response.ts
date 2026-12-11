import { ApiProperty } from '@nestjs/swagger';
import type { FeedbackSummary } from '../../domain/candidate-feedback-results.js';

/* Candidate feedback results (Q28 B5, BR-HIR-063/066) — built field by field. Anonymous: no names, never the remarks.
   Counts are per form version; while a version has fewer than 3 answers its counts are null (`shown` false). */

export class FeedbackResultChoiceResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'Very good' }) text: string;
  @ApiProperty({ type: Number, nullable: true, example: 7, description: 'Answers that picked it; null while hidden' })
  count: number | null;
}

export class FeedbackResultQuestionResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 1 }) position: number;
  @ApiProperty({ example: 'How was your interview experience?' }) text: string;
  @ApiProperty({ enum: ['SINGLE_CHOICE', 'MULTI_CHOICE'] }) type: 'SINGLE_CHOICE' | 'MULTI_CHOICE';
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 9,
    description: 'Answers that answered this question (an optional one may be left out); null while hidden',
  })
  answered: number | null;
  @ApiProperty({ type: [FeedbackResultChoiceResponse] }) choices: FeedbackResultChoiceResponse[];
}

export class FeedbackResultFormResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'Interview experience' }) name: string;
}

export class FeedbackResultVersionResponse {
  @ApiProperty({ type: FeedbackResultFormResponse }) form: FeedbackResultFormResponse;
  @ApiProperty({ format: 'uuid' }) versionId: string;
  @ApiProperty({ example: 2 }) version: number;
  @ApiProperty({ example: 9, description: 'Answered requests of this version' }) answered: number;
  @ApiProperty({ description: 'False while fewer than 3 answers: every count is null (small numbers identify people)' })
  shown: boolean;
  @ApiProperty({ type: [FeedbackResultQuestionResponse] }) questions: FeedbackResultQuestionResponse[];
}

export class CandidateFeedbackSummaryResponse {
  @ApiProperty({ example: 14, description: 'Requests made (one per completed interview asked)' }) requests: number;
  @ApiProperty({ example: 3, description: 'Still OPEN (waiting or expired)' }) open: number;
  @ApiProperty({ example: 9 }) answered: number;
  @ApiProperty({ example: 1 }) skipped: number;
  @ApiProperty({ example: 1, description: "Closed when the candidate's data was removed" }) closed: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 69,
    description: 'Answered ÷ (requests − skipped), a whole percent; null when nothing is left to answer',
  })
  responseRate: number | null;
  @ApiProperty({
    type: [FeedbackResultVersionResponse],
    description: 'Per form version asked, newest first',
  })
  versions: FeedbackResultVersionResponse[];

  static from(s: FeedbackSummary): CandidateFeedbackSummaryResponse {
    return {
      requests: s.requests,
      open: s.open,
      answered: s.answered,
      skipped: s.skipped,
      closed: s.closed,
      responseRate: s.responseRate,
      versions: s.versions.map((v) => ({
        form: { id: v.form.id, name: v.form.name },
        versionId: v.versionId,
        version: v.version,
        answered: v.answered,
        shown: v.shown,
        questions: v.questions.map((q) => ({
          id: q.id,
          position: q.position,
          text: q.text,
          type: q.type,
          answered: q.answered,
          choices: q.choices.map((c) => ({ id: c.id, text: c.text, count: c.count })),
        })),
      })),
    };
  }
}
