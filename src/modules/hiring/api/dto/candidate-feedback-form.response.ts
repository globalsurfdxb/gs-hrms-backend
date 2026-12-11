import { ApiProperty } from '@nestjs/swagger';
import { QUESTION_TYPES, type QuestionType } from '../../domain/candidate-feedback-form.js';
import type {
  FeedbackFormListRecord,
  FeedbackFormRecord,
  FeedbackVersionRecord,
} from '../../infrastructure/candidate-feedback-forms.repository.js';
import { person, PersonRefResponse } from './common.response.js';

/* Candidate feedback forms (BR-HIR-057/058) — built field by field. */

export class FeedbackChoiceResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 0 }) position: number;
  @ApiProperty({ example: 'Very clear' }) text: string;
}

export class FeedbackQuestionResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 0 }) position: number;
  @ApiProperty({ example: 'How clear was the information you got before the interview?' }) text: string;
  @ApiProperty({ enum: QUESTION_TYPES }) type: QuestionType;
  @ApiProperty() required: boolean;
  @ApiProperty({ type: Number, nullable: true, example: null }) minPicks: number | null;
  @ApiProperty({ type: Number, nullable: true, example: null }) maxPicks: number | null;
  @ApiProperty({ type: [FeedbackChoiceResponse] }) choices: FeedbackChoiceResponse[];
}

export class FeedbackVersionHeadResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 2 }) version: number;
  @ApiProperty() createdAt: string;
  @ApiProperty({ type: PersonRefResponse }) createdBy: PersonRefResponse;
}

export class FeedbackVersionResponse extends FeedbackVersionHeadResponse {
  @ApiProperty({ example: 'Final remarks' }) remarksLabel: string;
  @ApiProperty({ example: 1000, description: 'The longest final remarks a candidate may write' }) remarksMax: number;
  @ApiProperty({ type: [FeedbackQuestionResponse] }) questions: FeedbackQuestionResponse[];

  static from(v: FeedbackVersionRecord, remarksMax: number): FeedbackVersionResponse {
    return {
      ...head(v),
      remarksLabel: v.remarksLabel,
      remarksMax,
      questions: v.questions.map((q) => ({
        id: q.id,
        position: q.position,
        text: q.text,
        type: q.type,
        required: q.required,
        minPicks: q.minPicks,
        maxPicks: q.maxPicks,
        choices: q.choices.map((c) => ({ id: c.id, position: c.position, text: c.text })),
      })),
    };
  }
}

export class FeedbackFormUsageResponse {
  @ApiProperty({ example: 0, description: 'Jobs that ask with this form' }) jobs: number;
  @ApiProperty({ example: 0, description: 'Feedback requests made from any version' }) requests: number;
}

export class FeedbackFormSummaryResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'Interview experience' }) name: string;
  @ApiProperty() isDefault: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'Set while archived (cannot be picked on a job)' })
  archivedAt: string | null;
  @ApiProperty({ example: 2, description: 'The current (newest) version' }) version: number;
  @ApiProperty({ example: 4 }) questions: number;
  @ApiProperty({ example: 3, description: 'Jobs that ask with this form' }) jobs: number;
  @ApiProperty() updatedAt: string;
  @ApiProperty({ type: PersonRefResponse }) updatedBy: PersonRefResponse;

  static from(f: FeedbackFormListRecord): FeedbackFormSummaryResponse {
    const v = f.versions[0];
    return {
      id: f.id,
      name: f.name,
      isDefault: f.isDefault,
      archivedAt: f.archivedAt?.toISOString() ?? null,
      version: v?.version ?? 0,
      questions: v?._count.questions ?? 0,
      jobs: f._count.jobs,
      updatedAt: f.updatedAt.toISOString(),
      updatedBy: person(f.updatedBy),
    };
  }
}

export class FeedbackFormListResponse {
  @ApiProperty({ type: [FeedbackFormSummaryResponse], description: 'By name' }) forms: FeedbackFormSummaryResponse[];
}

export class FeedbackFormViewerResponse {
  @ApiProperty({ description: 'Operations → Settings → Edit' }) canEdit: boolean;
  @ApiProperty({ description: 'canEdit, not the default and nothing uses it (D9)' }) canDelete: boolean;
}

export class FeedbackFormResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'Interview experience' }) name: string;
  @ApiProperty() isDefault: boolean;
  @ApiProperty({ type: String, nullable: true }) archivedAt: string | null;
  @ApiProperty() createdAt: string;
  @ApiProperty({ type: PersonRefResponse }) createdBy: PersonRefResponse;
  @ApiProperty({ description: 'Send it back when changing the form' }) updatedAt: string;
  @ApiProperty({ type: PersonRefResponse }) updatedBy: PersonRefResponse;
  @ApiProperty({ type: FeedbackVersionResponse, description: 'The newest version — what new requests use' })
  current: FeedbackVersionResponse;
  @ApiProperty({ type: [FeedbackVersionHeadResponse], description: 'Every version, newest first' })
  versions: FeedbackVersionHeadResponse[];
  @ApiProperty({ type: FeedbackFormUsageResponse }) usage: FeedbackFormUsageResponse;
  @ApiProperty({ type: FeedbackFormViewerResponse }) viewer: FeedbackFormViewerResponse;

  static from(
    f: FeedbackFormRecord,
    current: FeedbackVersionResponse,
    usage: FeedbackFormUsageResponse,
    viewer: FeedbackFormViewerResponse,
  ): FeedbackFormResponse {
    return {
      id: f.id,
      name: f.name,
      isDefault: f.isDefault,
      archivedAt: f.archivedAt?.toISOString() ?? null,
      createdAt: f.createdAt.toISOString(),
      createdBy: person(f.createdBy),
      updatedAt: f.updatedAt.toISOString(),
      updatedBy: person(f.updatedBy),
      current,
      versions: f.versions.map(head),
      usage: { jobs: usage.jobs, requests: usage.requests },
      viewer: { canEdit: viewer.canEdit, canDelete: viewer.canDelete },
    };
  }
}

export class FeedbackFormOptionResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'Interview experience' }) name: string;
  @ApiProperty({ description: 'Pre-selected on a new job' }) isDefault: boolean;
}

export class FeedbackFormOptionsResponse {
  @ApiProperty({ type: [FeedbackFormOptionResponse], description: 'Forms that are not archived, by name' })
  forms: FeedbackFormOptionResponse[];
}

function head(
  v: Pick<FeedbackVersionRecord, 'id' | 'version' | 'createdAt' | 'createdBy'>,
): FeedbackVersionHeadResponse {
  return { id: v.id, version: v.version, createdAt: v.createdAt.toISOString(), createdBy: person(v.createdBy) };
}
