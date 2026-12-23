import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma, StoredFile } from '../../../generated/prisma/client.js';
import { conflict, notFound } from '../../../shared/errors/app-error.js';
import { assertEditable, type CaseStatus, type Draft } from '../domain/onboarding-draft.js';
import {
  assertImportable,
  assertNewLinkAllowed,
  assertRevocable,
  documentReceived,
  isJoinerFile,
  type FormStatus,
  type JoiningAnswers,
} from '../domain/joining-form.js';

/* The joiner's own form (O2). One row per case (`joining_forms`); every HR change and every joiner action writes an
   audit row in the same transaction, and the case's history gets the steps HR sees (sent, opened, submitted,
   imported, stopped) — never an answer, only section names. The joiner's saves are audited by section, with the IP.
   The joiner's papers (BR-ONB-025) go into the case's document slots: the case row is locked first, then the form
   row — the order a new link and a discard use. */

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
      // BR-ONB-025: which slots are filled, and by whom; names and sizes only of the joiner's own files.
      documents: {
        select: {
          slot: true,
          file: {
            select: {
              purpose: true,
              uploadedById: true,
              originalName: true,
              contentType: true,
              sizeBytes: true,
              createdAt: true,
            },
          },
        },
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

  /** The joiner sends the form; `check` validates the locked answers and the case's filled slots (BR-ONB-022) and
      returns the answers as stored (local mobiles). The joiner's own uploads and removals lock this row too, so the
      slots read are the ones they left. */
  submit(
    formId: string,
    check: (f: LockedForm, slots: ReadonlySet<string>) => JoiningAnswers,
    actor: AuditActor,
    ip?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const f = await lockForm(tx, formId);
      const docs = await tx.onboardingDocument.findMany({
        where: { onboardingId: f.onboardingId },
        select: { slot: true },
      });
      const answers = check(f, new Set(docs.map((d) => d.slot)));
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

  /** BR-ONB-025: the joiner's file into a slot of their case. The case row is locked, then the form row; `check` re-checks
      the link under both locks. An empty slot takes it; one holding the joiner's own earlier file swaps it (that file
      is removed last, so if its bytes cannot be deleted nothing changes); one HR filled is 409
      joining_form.document_received. `record` writes the file row (owned by the case's employee once there is one).
      Does not touch the case's `updatedAt` (uploads never conflict with the wizard); marks the form saved. */
  attachJoinerDocument(
    formId: string,
    slot: { slot: string; label: string },
    check: (f: LockedForm) => void,
    record: (tx: Prisma.TransactionClient, ownerEmployeeId: string | null) => Promise<{ id: string }>,
    remove: (tx: Prisma.TransactionClient, file: StoredFile) => Promise<void>,
    actor: AuditActor,
    ip?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const f = await lockJoinerCase(tx, formId);
      check(f);
      const where = { onboardingId_slot: { onboardingId: f.onboardingId, slot: slot.slot } };
      const held = await tx.onboardingDocument.findUnique({ where, select: { file: true } });
      if (held && !isJoinerFile(held.file)) throw documentReceived();
      if (held) {
        await tx.onboardingDocument.delete({ where });
        await this.documentEvent(tx, f.onboardingId, actor, 'removed', slot, held.file.id, ip);
      }
      const file = await record(tx, f.employeeId);
      await tx.onboardingDocument.create({ data: { onboardingId: f.onboardingId, slot: slot.slot, fileId: file.id } });
      await this.documentEvent(tx, f.onboardingId, actor, 'added', slot, file.id, ip);
      await tx.joiningForm.update({ where: { id: formId }, data: { savedAt: new Date() } });
      if (held) await remove(tx, held.file);
    });
  }

  /** BR-ONB-025: the joiner takes back a file they gave (locked and checked as above). 404 document.not_found when the
      slot is empty; 409 joining_form.document_received when HR filled it. `remove` runs last — the row, then the bytes. */
  detachJoinerDocument(
    formId: string,
    slot: { slot: string; label: string },
    check: (f: LockedForm) => void,
    remove: (tx: Prisma.TransactionClient, file: StoredFile) => Promise<void>,
    actor: AuditActor,
    ip?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const f = await lockJoinerCase(tx, formId);
      check(f);
      const where = { onboardingId_slot: { onboardingId: f.onboardingId, slot: slot.slot } };
      const held = await tx.onboardingDocument.findUnique({ where, select: { file: true } });
      if (!held) throw notFound('document');
      if (!isJoinerFile(held.file)) throw documentReceived();
      await tx.onboardingDocument.delete({ where });
      await this.documentEvent(tx, f.onboardingId, actor, 'removed', slot, held.file.id, ip);
      await tx.joiningForm.update({ where: { id: formId }, data: { savedAt: new Date() } });
      await remove(tx, held.file);
    });
  }

  /** The case's history and audit for a joiner's file — the slot and file id, never the file's name. */
  private async documentEvent(
    tx: Prisma.TransactionClient,
    onboardingId: string,
    actor: AuditActor,
    what: 'added' | 'removed',
    slot: { slot: string; label: string },
    fileId: string,
    ip?: string,
  ) {
    await event(tx, onboardingId, actor, `document_${what}`, slot.label);
    const values = { slot: slot.slot, fileId, from: 'joining_form' };
    await this.audit.record(
      {
        ...AUDIT,
        actor,
        action: `onboarding.document_${what}`,
        entityId: onboardingId,
        ...(what === 'added' ? { after: values } : { before: values }),
        ip,
      },
      tx,
    );
  }
}

/** The joiner's case row, then their form row (the order a new link and a discard use), with what the checks need. */
async function lockJoinerCase(
  tx: Prisma.TransactionClient,
  formId: string,
): Promise<LockedForm & { employeeId: string | null }> {
  const [c] = await tx.$queryRaw<{ employeeId: string | null }[]>`
    SELECT o.employee_id AS "employeeId" FROM onboardings o JOIN joining_forms f ON f.onboarding_id = o.id
    WHERE f.id = ${formId}::uuid FOR UPDATE OF o`;
  if (!c) throw notFound('joining_form');
  return { ...(await lockForm(tx, formId)), employeeId: c.employeeId };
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
