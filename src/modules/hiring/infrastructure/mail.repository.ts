import { Injectable } from '@nestjs/common';
import { AuditService, SYSTEM_ACTOR, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type {
  MailRuleKey,
  MailRuleMode,
  MailStatus,
  MailTemplateCategory,
  MailTrigger,
  Prisma,
} from '../../../generated/prisma/client.js';
import { AppError, conflict } from '../../../shared/errors/app-error.js';
import type { HiringScope } from '../domain/job-scope.js';
import { applicationInScope } from './job-scope.where.js';
import { PERSON } from './requisitions.repository.js';

/* The only place the hiring module touches Prisma for candidate email (step 8b): templates, stage rules, the sender
   settings and the messages (outbox and log). Every change and its audit row share one transaction. Message subjects
   and bodies are never copied into the audit log — the row records ids, trigger, status and recipient count. */

const TEMPLATE = {
  id: true,
  builtIn: true,
  name: true,
  category: true,
  subject: true,
  body: true,
  locationId: true,
  attachments: true,
  updatedAt: true,
  updatedBy: PERSON,
  location: { select: { id: true, name: true, city: true } },
} as const satisfies Prisma.MailTemplateSelect;

export type MailTemplateRecord = Prisma.MailTemplateGetPayload<{ select: typeof TEMPLATE }>;

const RULE = {
  key: true,
  templateId: true,
  mode: true,
  updatedAt: true,
  updatedBy: PERSON,
} as const satisfies Prisma.MailStageRuleSelect;

export type MailRuleRecord = Prisma.MailStageRuleGetPayload<{ select: typeof RULE }>;

const SETTINGS = {
  fromName: true,
  fromAddress: true,
  signature: true,
  updatedAt: true,
  updatedBy: PERSON,
} as const satisfies Prisma.MailSettingsSelect;

export type MailSettingsRecord = Prisma.MailSettingsGetPayload<{ select: typeof SETTINGS }>;

const MESSAGE = {
  id: true,
  candidateId: true,
  candidate: { select: { id: true, name: true } },
  applicationId: true,
  application: {
    select: { id: true, job: { select: { id: true, code: true, requisition: { select: { title: true } } } } },
  },
  templateId: true,
  templateName: true,
  trigger: true,
  status: true,
  fromName: true,
  fromAddress: true,
  toName: true,
  toAddress: true,
  cc: true,
  bcc: true,
  subject: true,
  body: true,
  missing: true,
  attempts: true,
  errorCode: true,
  createdById: true,
  createdByLabel: true,
  createdAt: true,
  decidedBy: PERSON,
  sentAt: true,
  updatedAt: true,
} as const satisfies Prisma.MailMessageSelect;

export type MailMessageRecord = Prisma.MailMessageGetPayload<{ select: typeof MESSAGE }>;

/** A message with what the send job needs (the encrypted private links). */
export type MailToSend = MailMessageRecord & { linksCipher: string | null };

export interface TemplateData {
  name: string;
  category: MailTemplateCategory;
  subject: string;
  body: string;
  locationId: string | null;
  attachments: string[];
}

export interface NewMessage {
  candidateId: string;
  applicationId: string | null;
  templateId: string | null;
  templateName: string | null;
  trigger: MailTrigger;
  status: Extract<MailStatus, 'DRAFT' | 'QUEUED'>;
  fromName: string;
  fromAddress: string;
  toName: string;
  toAddress: string;
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  missing: string[];
  linksCipher: string | null;
  /** A candidate feedback email's request (Q28 B4). */
  candidateFeedbackRequestId?: string | null;
}

export interface MessageFilter {
  q?: string;
  status?: MailStatus[];
  trigger?: MailTrigger;
  candidateId?: string;
}

export interface Decision {
  status: Extract<MailStatus, 'QUEUED' | 'SKIPPED'>;
  subject?: string;
  body?: string;
  cc?: string[];
  bcc?: string[];
  missing?: string[];
}

const AUDIT = { module: 'Hiring' } as const;

/** Messages the caller may read outside the full log: those of applications on their own jobs (BR-HIR-022). */
const messageInScope = (scope: HiringScope): Prisma.MailMessageWhereInput =>
  scope.all ? {} : { application: { is: applicationInScope(scope) } };

@Injectable()
export class MailRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /* ---------------------------------------------------------------- templates */

  templates() {
    return this.prisma.mailTemplate.findMany({ select: TEMPLATE, orderBy: { id: 'asc' } });
  }

  template(id: string) {
    return this.prisma.mailTemplate.findUnique({ where: { id }, select: TEMPLATE });
  }

  location(id: string) {
    return this.prisma.location.findUnique({ where: { id }, select: { id: true } });
  }

  createTemplate(id: string, data: TemplateData, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const saved = await tx.mailTemplate
        .create({
          data: { id, builtIn: false, ...data, updatedById: actor.id, updatedAt: new Date() },
          select: TEMPLATE,
        })
        .catch(nameTaken);
      await this.audit.record(
        {
          ...AUDIT,
          entityType: 'mail_template',
          entityId: id,
          actor,
          action: 'mail_template.created',
          after: summary(data),
        },
        tx,
      );
      return saved;
    });
  }

  /** Saves a template's text. A built-in keeps its id and stays a built-in. Guarded by the updatedAt read (409). */
  updateTemplate(before: MailTemplateRecord, data: TemplateData | null, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.mailTemplate
        .updateMany({
          where: { id: before.id, updatedAt: before.updatedAt },
          data: {
            ...(data ?? { name: null, category: null, subject: null, body: null, locationId: null, attachments: [] }),
            updatedById: actor.id,
            updatedAt: new Date(),
          },
        })
        .catch(nameTaken);
      if (count === 0) throw templateChanged();
      await this.audit.record(
        {
          ...AUDIT,
          entityType: 'mail_template',
          entityId: before.id,
          actor,
          action: data ? 'mail_template.updated' : 'mail_template.reset',
          before: before.name
            ? summary({
                name: before.name,
                category: before.category!,
                subject: before.subject!,
                body: before.body!,
                locationId: before.locationId,
                attachments: before.attachments,
              })
            : { followsDefault: true },
          after: data ? summary(data) : { followsDefault: true },
        },
        tx,
      );
      return tx.mailTemplate.findUniqueOrThrow({ where: { id: before.id }, select: TEMPLATE });
    });
  }

  /** BR-HIR-037: refused while a rule that sends uses it; rules that are off just lose it (FK SET NULL), and sent
      messages keep the name they were sent with. */
  deleteTemplate(before: MailTemplateRecord, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const using = await tx.mailStageRule.findMany({
        where: { templateId: before.id, mode: { not: 'OFF' } },
        select: { key: true },
      });
      if (using.length) {
        throw new AppError(
          'mail_template.in_use',
          'Stage emails send this template. Choose another template for them first.',
          409,
          { rules: using.map((r) => r.key) },
        );
      }
      const { count } = await tx.mailTemplate.deleteMany({ where: { id: before.id, updatedAt: before.updatedAt } });
      if (count === 0) throw templateChanged();
      await this.audit.record(
        {
          ...AUDIT,
          entityType: 'mail_template',
          entityId: before.id,
          actor,
          action: 'mail_template.deleted',
          before: { name: before.name },
        },
        tx,
      );
    });
  }

  /* ---------------------------------------------------------------- rules */

  rules() {
    return this.prisma.mailStageRule.findMany({ select: RULE, orderBy: { key: 'asc' } });
  }

  rule(key: MailRuleKey) {
    return this.prisma.mailStageRule.findUnique({ where: { key }, select: RULE });
  }

  setRule(before: MailRuleRecord, templateId: string | null, mode: MailRuleMode, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.mailStageRule.updateMany({
        where: { key: before.key, updatedAt: before.updatedAt },
        data: { templateId, mode, updatedById: actor.id, updatedAt: new Date() },
      });
      if (count === 0) {
        throw conflict('mail_rule.changed', 'Someone else changed this stage email just now. Reload and try again.');
      }
      await this.audit.record(
        {
          ...AUDIT,
          entityType: 'mail_rule',
          entityId: before.key,
          actor,
          action: 'mail_rule.updated',
          before: { templateId: before.templateId, mode: before.mode },
          after: { templateId, mode },
        },
        tx,
      );
      return tx.mailStageRule.findUniqueOrThrow({ where: { key: before.key }, select: RULE });
    });
  }

  /* ---------------------------------------------------------------- settings */

  settings() {
    return this.prisma.mailSettings.findUnique({ where: { id: 1 }, select: SETTINGS });
  }

  saveSettings(
    s: { fromName: string; fromAddress: string; signature: string },
    before: MailSettingsRecord | null,
    expectedUpdatedAt: Date | null,
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (before) {
        if (expectedUpdatedAt && before.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw settingsChanged();
        const { count } = await tx.mailSettings.updateMany({
          where: { id: 1, updatedAt: before.updatedAt },
          data: { ...s, updatedById: actor.id! },
        });
        if (count === 0) throw settingsChanged();
      } else {
        await tx.mailSettings.create({ data: { id: 1, ...s, updatedById: actor.id! } }).catch((e: unknown) => {
          if ((e as { code?: string }).code === 'P2002') throw settingsChanged();
          throw e;
        });
      }
      await this.audit.record(
        {
          ...AUDIT,
          entityType: 'mail_settings',
          entityId: '1',
          actor,
          action: 'mail_settings.saved',
          before: before
            ? { fromName: before.fromName, fromAddress: before.fromAddress, signatureLength: before.signature.length }
            : undefined,
          after: { fromName: s.fromName, fromAddress: s.fromAddress, signatureLength: s.signature.length },
        },
        tx,
      );
      return tx.mailSettings.findUniqueOrThrow({ where: { id: 1 }, select: SETTINGS });
    });
  }

  /* ---------------------------------------------------------------- what a message is about */

  /** The candidate, if the caller may see them (BR-HIR-022), with their applications in scope. */
  candidate(id: string, scope: HiringScope) {
    return this.prisma.candidate.findFirst({
      where: { id, ...(scope.all ? {} : { applications: { some: applicationInScope(scope) } }) },
      select: {
        id: true,
        name: true,
        email: true,
        locationId: true,
        removedAt: true,
        applications: {
          where: applicationInScope(scope),
          select: { id: true },
          orderBy: { appliedAt: 'desc' },
        },
      },
    });
  }

  /** What the merge fields are filled from, for one application. */
  context(applicationId: string) {
    return this.prisma.application.findUnique({
      where: { id: applicationId },
      select: {
        id: true,
        candidate: { select: { id: true, name: true, email: true } },
        job: {
          select: {
            code: true,
            recruiter: { select: { fullName: true } },
            candidateFeedbackFormId: true,
            candidateFeedbackRounds: true,
            requisition: {
              select: {
                title: true,
                department: { select: { name: true } },
                company: { select: { name: true } },
                location: { select: { id: true, name: true, city: true, timezone: true } },
              },
            },
          },
        },
        interviews: {
          where: { status: 'SCHEDULED' },
          select: { round: true, startsAt: true, timezone: true, mode: true, link: true },
          orderBy: { startsAt: 'asc' },
          take: 1,
        },
        offer: {
          select: { status: true, joiningDate: true, expiryDate: true, company: { select: { name: true } } },
        },
        docRequest: {
          select: {
            dueDate: true,
            linkIssuedAt: true,
            refStatus: true,
            refNote: true,
            items: {
              select: { label: true, hint: true, required: true, status: true, note: true },
              orderBy: { position: 'asc' },
            },
          },
        },
      },
    });
  }

  /* ---------------------------------------------------------------- messages */

  /** The mail log (full hiring access only — the caller checks), newest first. */
  async messages(f: MessageFilter, page: number, pageSize: number) {
    const q = f.q?.trim();
    const where: Prisma.MailMessageWhereInput = {
      ...(f.status?.length ? { status: { in: f.status } } : {}),
      ...(f.trigger ? { trigger: f.trigger } : {}),
      ...(f.candidateId ? { candidateId: f.candidateId } : {}),
      ...(q
        ? {
            OR: [
              { subject: { contains: q, mode: 'insensitive' } },
              { toAddress: { contains: q, mode: 'insensitive' } },
              { toName: { contains: q, mode: 'insensitive' } },
              { templateName: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.mailMessage.findMany({
        where,
        select: MESSAGE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.mailMessage.count({ where }),
    ]);
    return { items, total };
  }

  /** One message, if the caller may read it: everything with full access, otherwise their own jobs' messages. */
  message(id: string, scope: HiringScope) {
    return this.prisma.mailMessage.findFirst({ where: { id, ...messageInScope(scope) }, select: MESSAGE });
  }

  /** A candidate's messages the caller may read (the profile's Emails card), newest first. */
  forCandidate(candidateId: string, scope: HiringScope, take = 100) {
    return this.prisma.mailMessage.findMany({
      where: { candidateId, ...messageInScope(scope) },
      select: MESSAGE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
    });
  }

  /** Drafts waiting for a decision and messages that failed, oldest first (M1 "waiting to send"). */
  async outbox(scope: HiringScope, take = 200) {
    const where: Prisma.MailMessageWhereInput = { status: { in: ['DRAFT', 'FAILED'] }, ...messageInScope(scope) };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.mailMessage.findMany({
        where,
        select: MESSAGE,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take,
      }),
      this.prisma.mailMessage.count({ where }),
    ]);
    return { items, total };
  }

  createMessage(m: NewMessage, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const saved = await tx.mailMessage.create({
        data: { ...m, createdById: actor.id, createdByLabel: actor.label },
        select: MESSAGE,
      });
      await this.audit.record(
        {
          ...AUDIT,
          entityType: 'mail_message',
          entityId: saved.id,
          actor,
          action: m.status === 'DRAFT' ? 'mail.drafted' : 'mail.queued',
          after: messageAudit(saved),
        },
        tx,
      );
      return saved;
    });
  }

  /** Send (QUEUED, maybe with HR's edits) or skip a DRAFT, or send a FAILED one again. Guarded by updatedAt. */
  decide(before: MailMessageRecord, d: Decision, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.mailMessage.updateMany({
        where: { id: before.id, status: before.status, updatedAt: before.updatedAt },
        data: {
          status: d.status,
          ...(d.subject !== undefined ? { subject: d.subject } : {}),
          ...(d.body !== undefined ? { body: d.body } : {}),
          ...(d.cc ? { cc: d.cc } : {}),
          ...(d.bcc ? { bcc: d.bcc } : {}),
          ...(d.missing ? { missing: d.missing } : {}),
          ...(d.status === 'SKIPPED' ? { linksCipher: null } : { errorCode: null, attempts: 0 }),
          decidedById: actor.id,
        },
      });
      if (count === 0) {
        throw conflict('mail.changed', 'This email was changed or sent just now. Reload it.');
      }
      const saved = await tx.mailMessage.findUniqueOrThrow({ where: { id: before.id }, select: MESSAGE });
      await this.audit.record(
        {
          ...AUDIT,
          entityType: 'mail_message',
          entityId: before.id,
          actor,
          action:
            d.status === 'SKIPPED' ? 'mail.skipped' : before.status === 'FAILED' ? 'mail.retried' : 'mail.approved',
          before: { status: before.status },
          after: { ...messageAudit(saved), edited: d.subject !== undefined || d.body !== undefined },
        },
        tx,
      );
      return saved;
    });
  }

  /** For the send job: a QUEUED message with its encrypted links; null when it is not (or no longer) queued. */
  toSend(id: string): Promise<MailToSend | null> {
    return this.prisma.mailMessage.findFirst({
      where: { id, status: 'QUEUED' },
      select: { ...MESSAGE, linksCipher: true },
    });
  }

  /** True when the message still carries a private link (offer, documents, joining form) for the candidate alone. */
  async hasPrivateLinks(id: string): Promise<boolean> {
    const m = await this.prisma.mailMessage.findUnique({ where: { id }, select: { linksCipher: true } });
    return !!m?.linksCipher;
  }

  markSent(id: string, providerId: string | null) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.mailMessage.updateMany({
        where: { id, status: 'QUEUED' },
        data: { status: 'SENT', sentAt: new Date(), providerId, linksCipher: null, errorCode: null },
      });
      if (count)
        await this.audit.record(
          { ...AUDIT, entityType: 'mail_message', entityId: id, actor: SYSTEM_ACTOR, action: 'mail.sent' },
          tx,
        );
    });
  }

  /** A failed attempt. `final` = no more retries: the message becomes FAILED (its links are kept for a resend). */
  markFailed(id: string, errorCode: string, final: boolean) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.mailMessage.updateMany({
        where: { id, status: 'QUEUED' },
        data: { attempts: { increment: 1 }, errorCode, ...(final ? { status: 'FAILED' } : {}) },
      });
      if (count && final)
        await this.audit.record(
          {
            ...AUDIT,
            entityType: 'mail_message',
            entityId: id,
            actor: SYSTEM_ACTOR,
            action: 'mail.failed',
            after: { errorCode },
          },
          tx,
        );
    });
  }

  attempts(id: string) {
    return this.prisma.mailMessage.findUnique({ where: { id }, select: { attempts: true } });
  }

  /** Emails of this kind still waiting for an application (DRAFT or FAILED) can no longer be right — e.g. their offer
      link stopped working: they become SKIPPED with `mail.superseded`, their links cleared. Returns their ids. With
      `feedbackRequestId`, only that candidate feedback request's emails (an application has one per interview). */
  supersede(applicationId: string, triggers: MailTrigger[], actor: AuditActor, feedbackRequestId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const stale = await tx.mailMessage.findMany({
        where: {
          applicationId,
          trigger: { in: triggers },
          status: { in: ['DRAFT', 'FAILED'] },
          ...(feedbackRequestId && { candidateFeedbackRequestId: feedbackRequestId }),
        },
        select: { id: true, trigger: true },
      });
      if (!stale.length) return [];
      const ids = stale.map((s) => s.id);
      await tx.mailMessage.updateMany({
        where: { id: { in: ids }, status: { in: ['DRAFT', 'FAILED'] } },
        data: { status: 'SKIPPED', errorCode: 'mail.superseded', linksCipher: null },
      });
      for (const { id, trigger } of stale) {
        await this.audit.record(
          {
            ...AUDIT,
            entityType: 'mail_message',
            entityId: id,
            actor,
            action: 'mail.superseded',
            after: { applicationId, trigger },
          },
          tx,
        );
      }
      return ids;
    });
  }

  /** M3: deletes messages made before the cutoff; one audit row with the count. */
  purgeBefore(cutoff: Date) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.mailMessage.deleteMany({ where: { createdAt: { lt: cutoff } } });
      if (count)
        await this.audit.record(
          {
            ...AUDIT,
            entityType: 'mail_message',
            actor: SYSTEM_ACTOR,
            action: 'mail.retention_purged',
            after: { count, before: cutoff.toISOString() },
          },
          tx,
        );
      return count;
    });
  }
}

/** A template in the audit log: its fields without the body text (it can be long), with its length. */
const summary = (d: TemplateData) => ({
  name: d.name,
  category: d.category,
  subject: d.subject,
  bodyLength: d.body.length,
  locationId: d.locationId,
  attachments: d.attachments,
});

const messageAudit = (m: MailMessageRecord) => ({
  candidateId: m.candidateId,
  applicationId: m.applicationId,
  templateId: m.templateId,
  trigger: m.trigger,
  status: m.status,
  recipients: 1 + m.cc.length + m.bcc.length,
  // Who else got a copy (staff or agency addresses) — so a copy sent somewhere it should not go can be traced.
  cc: m.cc,
  bcc: m.bcc,
});

const nameTaken = (e: unknown): never => {
  if ((e as { code?: string }).code === 'P2002') {
    throw conflict('mail_template.name_taken', 'Another template already has this name');
  }
  throw e;
};

const templateChanged = () =>
  conflict('mail_template.changed', 'Someone else changed this template just now. Reload it and try again.');

const settingsChanged = () =>
  conflict('mail_settings.changed', 'Someone else changed the email settings. Reload them and try again.');
