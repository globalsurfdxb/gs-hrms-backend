import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { notFound } from '../../../shared/errors/app-error.js';
import type {
  CreateFeedbackFormDto,
  FeedbackFormActionDto,
  UpdateFeedbackFormDto,
} from '../api/dto/candidate-feedback-form.dto.js';
import {
  FeedbackFormListResponse,
  FeedbackFormOptionsResponse,
  FeedbackFormResponse,
  FeedbackFormSummaryResponse,
  FeedbackVersionResponse,
} from '../api/dto/candidate-feedback-form.response.js';
import {
  assertCanArchive,
  assertCanDelete,
  assertCanRestore,
  assertNotArchived,
  checkForm,
  FORM_LIMITS,
  formInUse,
} from '../domain/candidate-feedback-form.js';
import {
  CandidateFeedbackFormsRepository,
  type FeedbackFormRecord,
} from '../infrastructure/candidate-feedback-forms.repository.js';
import { conflict } from '../../../shared/errors/app-error.js';

/* Candidate feedback forms — Operations → Settings (decided 2026-12-11: D2, D9, D12; BR-HIR-057/058). No HTTP and no
   Prisma. The candidate's review of the interview, never the interviewer's scorecard (spec Q5). */

@Injectable()
export class CandidateFeedbackFormsService {
  constructor(private readonly forms: CandidateFeedbackFormsRepository) {}

  async list(): Promise<FeedbackFormListResponse> {
    return { forms: (await this.forms.list()).map((f) => FeedbackFormSummaryResponse.from(f)) };
  }

  /** The job form's picker (BR-HIR-059): forms that are not archived; the default is pre-selected. */
  async options(): Promise<FeedbackFormOptionsResponse> {
    return { forms: (await this.forms.options()).map((f) => ({ id: f.id, name: f.name, isDefault: f.isDefault })) };
  }

  async get(id: string, user: AuthUser): Promise<FeedbackFormResponse> {
    return this.response(await this.found(id), user);
  }

  /** An older version, to read answers against the questions they were given. */
  async version(id: string, version: number): Promise<FeedbackVersionResponse> {
    // A number no version can have (outside a Postgres integer) is simply not found — never sent to the database.
    const v = version >= 1 && version <= 2_147_483_647 ? await this.forms.version(id, version) : null;
    if (!v) throw notFound('candidate_feedback_form_version');
    return FeedbackVersionResponse.from(v, FORM_LIMITS.remarksMax);
  }

  /** BR-HIR-057: a new form at version 1. */
  async create(dto: CreateFeedbackFormDto, user: AuthUser): Promise<FeedbackFormResponse> {
    const id = await this.forms.create(checkForm(dto), dto.isDefault ?? false, actorOf(user));
    return this.get(id, user);
  }

  /** BR-HIR-058: every save is the next version; requests already made keep theirs. */
  async save(id: string, dto: UpdateFeedbackFormDto, user: AuthUser): Promise<FeedbackFormResponse> {
    const before = await this.found(id);
    assertNotArchived(before);
    const form = checkForm(dto);
    await this.forms.save(before, guarded(before, dto), form, actorOf(user));
    return this.get(id, user);
  }

  async makeDefault(id: string, dto: FeedbackFormActionDto, user: AuthUser): Promise<FeedbackFormResponse> {
    const before = await this.found(id);
    assertNotArchived(before);
    guarded(before, dto);
    if (!before.isDefault) await this.forms.makeDefault(before, actorOf(user));
    return this.get(id, user);
  }

  async archive(id: string, dto: FeedbackFormActionDto, user: AuthUser): Promise<FeedbackFormResponse> {
    const before = await this.found(id);
    assertCanArchive(before);
    guarded(before, dto);
    await this.forms.setArchived(before, true, actorOf(user));
    return this.get(id, user);
  }

  async restore(id: string, dto: FeedbackFormActionDto, user: AuthUser): Promise<FeedbackFormResponse> {
    const before = await this.found(id);
    assertCanRestore(before);
    guarded(before, dto);
    await this.forms.setArchived(before, false, actorOf(user));
    return this.get(id, user);
  }

  /** D9: only a form nothing ever used; otherwise archive it. */
  async remove(id: string, user: AuthUser): Promise<void> {
    const before = await this.found(id);
    assertCanDelete(before, await this.forms.usage(id));
    await this.forms.remove(before, actorOf(user));
  }

  /* ---------------------------------------------------------------- helpers */

  private async found(id: string): Promise<FeedbackFormRecord> {
    const f = await this.forms.find(id);
    if (!f) throw notFound('candidate_feedback_form');
    return f;
  }

  private async response(f: FeedbackFormRecord, user: AuthUser): Promise<FeedbackFormResponse> {
    const newest = f.versions[0];
    const current = newest ? await this.forms.version(f.id, newest.version) : null;
    if (!current) throw new Error(`Candidate feedback form ${f.id} has no version`);
    const usage = await this.forms.usage(f.id);
    const canEdit = hasPermission(user.permissions, PERMISSIONS.hiring.settings, 'edit');
    return FeedbackFormResponse.from(f, FeedbackVersionResponse.from(current, FORM_LIMITS.remarksMax), usage, {
      canEdit,
      canDelete: canEdit && !f.isDefault && !formInUse(usage),
    });
  }
}

/** Optimistic concurrency: the caller acts on what they read (409 otherwise); the write checks it again. */
function guarded(before: FeedbackFormRecord, dto: { updatedAt: string }): Date {
  const read = new Date(dto.updatedAt);
  if (read.getTime() !== before.updatedAt.getTime()) {
    throw conflict(
      'candidate_feedback_form.changed',
      'Someone else changed this feedback form just now. Reload it and try again.',
    );
  }
  return before.updatedAt;
}
