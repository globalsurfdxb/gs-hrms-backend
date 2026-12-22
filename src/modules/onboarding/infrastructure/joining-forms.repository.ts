import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { conflict, notFound } from '../../../shared/errors/app-error.js';
import { assertEditable, type CaseStatus, type Draft } from '../domain/onboarding-draft.js';
import {
  assertImportable,
  assertNewLinkAllowed,
  assertRevocable,
  type FormStatus,
  type JoiningAnswers,
} from '../domain/joining-form.js';

/* The joiner's own form (O2). One row per case (`joining_forms`); every HR change and every joiner action writes an
   audit row in the same transaction, and the case's history gets the steps HR sees (sent, opened, submitted,
   imported, stopped) — never an answer, only section names. The joiner's saves are audited by section, with the IP. */

const AUDIT = { module: 'Onboarding', entityType: 'onboarding' } as const;

/** What the public link needs: the form, and the case it belongs to (never more than the page shows). */
const BY_TOKEN = {
  id: true,
  onboardingId: true,
  status: true,
  dueDate: true,
  lastDay: true,
  answers: true,
  submittedAt: true,
  onboarding: {
    select: {
      status: true,
      name: true,
      offerId: true,
      joiningDate: true,
      draft: true,
      location: {
        select: { id: true, name: true, template: true, phoneCode: true, phoneDigits: true, timezone: true },
      },
    },
  },
} as const;

export type LinkRecord = Prisma.JoiningFormGetPayload<{ select: typeof BY_TOKEN }>;

/** HR's view of the form on the case (part of the case query). */
export const FORM_SUMMARY = {
  status: true,
  dueDate: true,
  lastDay: true,
  sentAt: true,
  sentBy: { select: { id: true, employeeCode: true, fullName: true } },
  openedAt: true,
  savedAt: true,
  submittedAt: true,
  importedAt: true,
  revokedAt: true,
} as const;

export type FormSummaryRecord = Prisma.JoiningFormGetPayload<{ select: typeof FORM_SUMMARY }>;

export interface NewLink {
  tokenHash: string;
  dueDate: string;
  lastDay: string;
  /** The joiner's starting answers on a new form (name and contact details the case already holds). */
  seed: JoiningAnswers;
}

/** The form as locked for a joiner's write. */
export interface LockedForm {
  id: string;
  onboardingId: string;
  tokenHash: string;
  status: FormStatus;
  lastDay: string;
  caseStatus: CaseStatus;
  answers: JoiningAnswers;
}

const day = (d: string) => new Date(`${d}T00:00:00Z`);
const json = (v: unknown) => v as Prisma.InputJsonValue;

@Injectable()
export class JoiningFormsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  byTokenHash(tokenHash: string) {
    return this.prisma.joiningForm.findUnique({ where: { tokenHash }, select: BY_TOKEN });
  }

  /** BR-ONB-002: a new link for the case — made, or replacing the old one (its hash is overwritten, so the old link
      stops working); the answers stay. The case row is locked so a submit or discard cannot slip in between. */
  makeLink(onboardingId: string, link: NewLink, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      await lockCase(tx, onboardingId);
      const [before] = await tx.$queryRaw<{ status: FormStatus; openedAt: Date | null }[]>`
        SELECT status::text AS status, opened_at AS "openedAt" FROM joining_forms
        WHERE onboarding_id = ${onboardingId}::uuid FOR UPDATE`;
      assertNewLinkAllowed(before?.status ?? null);
      const now = new Date();
      const status: FormStatus = before?.openedAt ? 'OPENED' : 'SENT';
      const data = {
        tokenHash: link.tokenHash,
        status,
        dueDate: day(link.dueDate),
        lastDay: day(link.lastDay),
        sentById: actor.id!,
        sentAt: now,
        revokedAt: null,
      };
      await tx.joiningForm.upsert({
        where: { onboardingId },
        create: { onboardingId, answers: json(link.seed), ...data },
        update: data,
      });
      await event(
        tx,
        onboardingId,
        actor,
        'joining_form_sent',
        `${before ? 'New link (the old one stops working)' : 'Link made'} · complete by ${link.dueDate}`,
      );
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'onboarding.joining_form_link',
          entityId: onboardingId,
          before: before ? { status: before.status } : undefined,
          after: { status, dueDate: link.dueDate, lastDay: link.lastDay, replaced: !!before },
        },
        tx,
      );
    });
  }

  /** HR stops a link that is still working (sent to the wrong address, say). The answers stay for a new link. */
  revoke(onboardingId: string, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      await lockCase(tx, onboardingId);
      const [f] = await tx.$queryRaw<{ id: string; status: FormStatus }[]>`
        SELECT id, status::text AS status FROM joining_forms WHERE onboarding_id = ${onboardingId}::uuid FOR UPDATE`;
      assertRevocable(f?.status ?? null);
      await tx.joiningForm.update({ where: { id: f!.id }, data: { status: 'REVOKED', revokedAt: new Date() } });
      await event(tx, onboardingId, actor, 'joining_form_revoked', 'Link stopped');
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'onboarding.joining_form_revoked',
          entityId: onboardingId,
          after: { status: 'REVOKED' },
        },
        tx,
      );
    });
  }

  /** Every open of the link is audited with the IP; the first moves SENT to OPENED (HR sees "opened"). */
  recordOpened(r: LinkRecord, actor: AuditActor, ip?: string) {
    return this.prisma.$transaction(async (tx) => {
      let first = false;
      if (r.status === 'SENT') {
        const { count } = await tx.joiningForm.updateMany({
          where: { id: r.id, status: 'SENT' },
          data: { status: 'OPENED', openedAt: new Date() },
        });
        first = count === 1;
        if (first) await event(tx, r.onboardingId, actor, 'joining_form_opened', null);
      }
      await this.audit.record(
        { ...AUDIT, actor, action: 'onboarding.joining_form_viewed', entityId: r.onboardingId, after: { first }, ip },
        tx,
      );
    });
  }

  /** The joiner's answers, worked out from the locked row (`change` re-checks the rules). Audited by section only. */
  saveAnswers(
    formId: string,
    change: (f: LockedForm) => { answers: JoiningAnswers; sections: string[] },
    actor: AuditActor,
    ip?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const f = await lockForm(tx, formId);
      const { answers, sections } = change(f);
      await tx.joiningForm.update({ where: { id: formId }, data: { answers: json(answers), savedAt: new Date() } });
      await this.audit.record(
        { ...AUDIT, actor, action: 'onboarding.joining_form_saved', entityId: f.onboardingId, after: { sections }, ip },
        tx,
      );
    });
  }

  /** The joiner sends the form; `check` validates the locked answers and returns them as stored (local mobiles). */
  submit(formId: string, check: (f: LockedForm) => JoiningAnswers, actor: AuditActor, ip?: string) {
    return this.prisma.$transaction(async (tx) => {
      const f = await lockForm(tx, formId);
      const answers = check(f);
      await tx.joiningForm.update({
        where: { id: formId },
        data: { answers: json(answers), status: 'SUBMITTED', submittedAt: new Date(), savedAt: new Date() },
      });
      await event(tx, f.onboardingId, actor, 'joining_form_submitted', 'Ready to fill the case from it');
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'onboarding.joining_form_submitted',
          entityId: f.onboardingId,
          before: { status: f.status },
          after: { status: 'SUBMITTED' },
          ip,
        },
        tx,
      );
    });
  }

  /** BR-ONB-023: HR fills the case from the submitted answers. The case is guarded by `updatedAt` (as a save); the form
      row is locked so the answers read are the submitted ones. `fill` works out the new draft and name. */
  importInto(
    before: { id: string; updatedAt: Date },
    fill: (answers: JoiningAnswers) => { draft: Draft; name: string; sections: string[] },
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const [f] = await tx.$queryRaw<{ id: string; status: FormStatus; answers: JoiningAnswers }[]>`
        SELECT id, status::text AS status, answers FROM joining_forms
        WHERE onboarding_id = ${before.id}::uuid FOR UPDATE`;
      assertImportable(f?.status ?? null);
      const { draft, name, sections } = fill(f!.answers);
      const { count } = await tx.onboarding.updateMany({
        where: { id: before.id, updatedAt: before.updatedAt, status: { in: ['DRAFT', 'SENT_BACK'] } },
        data: { draft: json(draft), name },
      });
      if (count === 0) throw conflict('onboarding.changed', 'This onboarding was changed by someone else. Reload it.');
      await tx.joiningForm.update({ where: { id: f!.id }, data: { importedAt: new Date() } });
      await event(
        tx,
        before.id,
        actor,
        'joining_form_imported',
        sections.length ? `Steps: ${sections.join(', ')}` : null,
      );
      await this.audit.record(
        { ...AUDIT, actor, action: 'onboarding.joining_form_imported', entityId: before.id, after: { sections } },
        tx,
      );
    });
  }
}

/** BR-ONB-003 / BR-ONB-009: inside a discard (by HR, or the candidate backed out) the form stops and its answers are
    wiped; on approval only the answers are wiped (the employee record holds them now). Part of the caller's
    transaction. */
export async function closeJoiningForm(tx: Prisma.TransactionClient, onboardingId: string, stop: boolean) {
  if (stop) {
    await tx.joiningForm.updateMany({
      where: { onboardingId, status: { not: 'REVOKED' } },
      data: { status: 'REVOKED', revokedAt: new Date() },
    });
  }
  await tx.joiningForm.updateMany({ where: { onboardingId }, data: { answers: {} } });
}

async function lockCase(tx: Prisma.TransactionClient, onboardingId: string) {
  const [c] = await tx.$queryRaw<{ status: CaseStatus }[]>`
    SELECT status::text AS status FROM onboardings WHERE id = ${onboardingId}::uuid FOR UPDATE`;
  if (!c) throw notFound('onboarding');
  assertEditable(c.status);
}

async function lockForm(tx: Prisma.TransactionClient, formId: string): Promise<LockedForm> {
  const [f] = await tx.$queryRaw<
    {
      id: string;
      onboardingId: string;
      tokenHash: string;
      status: FormStatus;
      lastDay: Date;
      caseStatus: CaseStatus;
      answers: unknown;
    }[]
  >`
    SELECT f.id, f.onboarding_id AS "onboardingId", f.token_hash AS "tokenHash", f.status::text AS status,
           f.last_day AS "lastDay",
           o.status::text AS "caseStatus", f.answers
    FROM joining_forms f JOIN onboardings o ON o.id = f.onboarding_id
    WHERE f.id = ${formId}::uuid FOR UPDATE OF f`;
  if (!f) throw notFound('joining_form');
  return { ...f, lastDay: f.lastDay.toISOString().slice(0, 10), answers: (f.answers ?? {}) as JoiningAnswers };
}

function event(
  tx: Prisma.TransactionClient,
  onboardingId: string,
  actor: AuditActor,
  action: string,
  note: string | null,
) {
  return tx.onboardingEvent.create({
    data: { onboardingId, actorId: actor.id, actorLabel: actor.label, action, note },
  });
}
