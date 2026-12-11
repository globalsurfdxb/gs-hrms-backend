import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';
import type { CheckedForm, FormUsage } from '../domain/candidate-feedback-form.js';
import { PERSON } from './requisitions.repository.js';

/* Candidate feedback forms and their versions (BR-HIR-057/058). The only file that touches these tables. Every write
   is one transaction with its audit row; a change is guarded by the updatedAt the caller read. Audit rows carry names,
   counts and version numbers — question text is HR's own wording, not personal data, but it is not copied there. */

const AUDIT = { module: 'Hiring', entityType: 'candidate_feedback_form' } as const;

const VERSION_HEAD = {
  id: true,
  version: true,
  createdAt: true,
  createdBy: PERSON,
} as const;

const VERSION = {
  ...VERSION_HEAD,
  remarksLabel: true,
  questions: {
    orderBy: { position: 'asc' },
    select: {
      id: true,
      position: true,
      text: true,
      type: true,
      required: true,
      minPicks: true,
      maxPicks: true,
      choices: { orderBy: { position: 'asc' }, select: { id: true, position: true, text: true } },
    },
  },
} as const satisfies Prisma.CandidateFeedbackFormVersionSelect;

const FORM_HEAD = {
  id: true,
  name: true,
  isDefault: true,
  archivedAt: true,
  updatedAt: true,
  updatedBy: PERSON,
  _count: { select: { jobs: true } },
} as const;

const FORM_LIST = {
  ...FORM_HEAD,
  versions: {
    orderBy: { version: 'desc' },
    take: 1,
    select: { version: true, _count: { select: { questions: true } } },
  },
} as const satisfies Prisma.CandidateFeedbackFormSelect;

const FORM = {
  ...FORM_HEAD,
  createdAt: true,
  createdBy: PERSON,
  versions: { orderBy: { version: 'desc' }, select: VERSION_HEAD },
} as const satisfies Prisma.CandidateFeedbackFormSelect;

export type FeedbackFormListRecord = Prisma.CandidateFeedbackFormGetPayload<{ select: typeof FORM_LIST }>;
export type FeedbackFormRecord = Prisma.CandidateFeedbackFormGetPayload<{ select: typeof FORM }>;
export type FeedbackVersionRecord = Prisma.CandidateFeedbackFormVersionGetPayload<{ select: typeof VERSION }>;

@Injectable()
export class CandidateFeedbackFormsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list() {
    return this.prisma.candidateFeedbackForm.findMany({ select: FORM_LIST, orderBy: { name: 'asc' } });
  }

  /** The forms a job may ask with: not archived (BR-HIR-059). */
  options() {
    return this.prisma.candidateFeedbackForm.findMany({
      where: { archivedAt: null },
      select: { id: true, name: true, isDefault: true },
      orderBy: { name: 'asc' },
    });
  }

  find(id: string) {
    return this.prisma.candidateFeedbackForm.findUnique({ where: { id }, select: FORM });
  }

  version(formId: string, version: number) {
    return this.prisma.candidateFeedbackFormVersion.findUnique({
      where: { formId_version: { formId, version } },
      select: VERSION,
    });
  }

  /** D9: what uses the form — jobs that ask with it and the feedback requests made from it. The foreign keys
      (ON DELETE RESTRICT) stop a delete in the database too. */
  async usage(formId: string): Promise<FormUsage> {
    const [jobs, requests] = await this.prisma.$transaction([
      this.prisma.job.count({ where: { candidateFeedbackFormId: formId } }),
      this.prisma.candidateFeedbackRequest.count({ where: { version: { formId } } }),
    ]);
    return { jobs, requests };
  }

  /** The form a job is given (BR-HIR-059): whether it exists and is archived. */
  head(id: string) {
    return this.prisma.candidateFeedbackForm.findUnique({ where: { id }, select: { id: true, archivedAt: true } });
  }

  /** The default form, pre-selected on a new job; none when there is no default. */
  defaultForm() {
    return this.prisma.candidateFeedbackForm.findFirst({ where: { isDefault: true }, select: { id: true } });
  }

  /** A new form at version 1; made the default if asked (the previous default stops being one). */
  create(form: CheckedForm, makeDefault: boolean, actor: AuditActor) {
    const by = employeeOf(actor);
    return this.prisma.$transaction(async (tx) => {
      if (makeDefault)
        await tx.candidateFeedbackForm.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      const saved = await tx.candidateFeedbackForm
        .create({
          data: {
            name: form.name,
            isDefault: makeDefault,
            createdById: by,
            updatedById: by,
            updatedAt: new Date(),
            versions: { create: versionData(form, 1, by) },
          },
          select: { id: true },
        })
        .catch(nameTaken);
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'candidate_feedback_form.created',
          entityId: saved.id,
          after: { name: form.name, version: 1, questions: form.questions.length, isDefault: makeDefault },
        },
        tx,
      );
      return saved.id;
    });
  }

  /** BR-HIR-058: a save is the next version; the form row moves only if nobody changed it since `read`. */
  save(before: FeedbackFormRecord, read: Date, form: CheckedForm, actor: AuditActor) {
    const by = employeeOf(actor);
    const version = (before.versions[0]?.version ?? 0) + 1;
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.candidateFeedbackForm
        .updateMany({
          where: { id: before.id, updatedAt: read, archivedAt: null },
          data: { name: form.name, updatedById: by, updatedAt: new Date() },
        })
        .catch(nameTaken);
      if (count === 0) throw formChanged();
      await tx.candidateFeedbackFormVersion.create({ data: { formId: before.id, ...versionData(form, version, by) } });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'candidate_feedback_form.saved',
          entityId: before.id,
          before: { name: before.name, version: version - 1 },
          after: { name: form.name, version, questions: form.questions.length },
        },
        tx,
      );
    });
  }

  /** One default at a time (partial unique index); never an archived form. */
  makeDefault(before: FeedbackFormRecord, actor: AuditActor) {
    const by = employeeOf(actor);
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.candidateFeedbackForm.findFirst({ where: { isDefault: true }, select: { id: true } });
      await tx.candidateFeedbackForm.updateMany({
        where: { isDefault: true, id: { not: before.id } },
        data: { isDefault: false, updatedById: by, updatedAt: new Date() },
      });
      const { count } = await tx.candidateFeedbackForm.updateMany({
        where: { id: before.id, updatedAt: before.updatedAt, archivedAt: null },
        data: { isDefault: true, updatedById: by, updatedAt: new Date() },
      });
      if (count === 0) throw formChanged();
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'candidate_feedback_form.default_set',
          entityId: before.id,
          before: { defaultFormId: previous?.id ?? null },
          after: { defaultFormId: before.id },
        },
        tx,
      );
    });
  }

  /** Archive (`archived` true) or restore; the default is never archived (also a CHECK). */
  setArchived(before: FeedbackFormRecord, archived: boolean, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.candidateFeedbackForm.updateMany({
        where: { id: before.id, updatedAt: before.updatedAt, isDefault: false },
        data: { archivedAt: archived ? new Date() : null, updatedById: employeeOf(actor), updatedAt: new Date() },
      });
      if (count === 0) throw formChanged();
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: archived ? 'candidate_feedback_form.archived' : 'candidate_feedback_form.restored',
          entityId: before.id,
          after: { name: before.name },
        },
        tx,
      );
    });
  }

  /** D9: only a form nothing used — its versions, questions and choices go with it (cascade). */
  remove(before: FeedbackFormRecord, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.candidateFeedbackForm
        .deleteMany({ where: { id: before.id, updatedAt: before.updatedAt, isDefault: false } })
        .catch(inUse);
      if (count === 0) throw formChanged();
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'candidate_feedback_form.deleted',
          entityId: before.id,
          before: { name: before.name, versions: before.versions.length },
        },
        tx,
      );
    });
  }
}

function versionData(form: CheckedForm, version: number, by: string) {
  return {
    version,
    remarksLabel: form.remarksLabel,
    createdById: by,
    questions: {
      create: form.questions.map((q, position) => ({
        position,
        text: q.text,
        type: q.type,
        required: q.required,
        minPicks: q.minPicks,
        maxPicks: q.maxPicks,
        choices: { create: q.choices.map((text, p) => ({ position: p, text })) },
      })),
    },
  };
}

/** Forms are kept by people (Operations → Settings); the system never writes one. */
function employeeOf(actor: AuditActor): string {
  if (!actor.id) throw new Error('A candidate feedback form is changed by an employee');
  return actor.id;
}

const nameTaken = (e: unknown): never => {
  if ((e as { code?: string }).code === 'P2002') {
    throw conflict('candidate_feedback_form.name_taken', 'Another feedback form already has this name');
  }
  throw e;
};

const inUse = (e: unknown): never => {
  if ((e as { code?: string }).code === 'P2003') {
    throw conflict('candidate_feedback_form.in_use', 'This form has been used. Archive it instead.');
  }
  throw e;
};

const formChanged = () =>
  conflict(
    'candidate_feedback_form.changed',
    'Someone else changed this feedback form just now. Reload it and try again.',
  );
