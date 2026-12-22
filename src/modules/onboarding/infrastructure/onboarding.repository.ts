import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma, StoredFile } from '../../../generated/prisma/client.js';
import { conflict, notFound } from '../../../shared/errors/app-error.js';
import { assertEditable, type CaseStatus, type Draft } from '../domain/onboarding-draft.js';
import { closeJoiningForm, FORM_SUMMARY } from './joining-forms.repository.js';

/* Onboarding cases (O1a). Every change writes an OnboardingEvent and an audit row in the same transaction (rule 11);
   neither ever holds an answer — only which steps changed. Writes are guarded by `updatedAt` (optimistic). */

const AUDIT = { module: 'Onboarding', entityType: 'onboarding' } as const;
const PERSON = { select: { id: true, employeeCode: true, fullName: true } } as const;

const CASE = {
  id: true,
  code: true,
  offerId: true,
  employeeId: true,
  locationId: true,
  status: true,
  step: true,
  name: true,
  joiningDate: true,
  draft: true,
  requestedRoleId: true,
  submittedById: true,
  submittedAt: true,
  decidedById: true,
  decidedAt: true,
  decisionNote: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  location: {
    select: {
      id: true,
      name: true,
      template: true,
      currency: true,
      phoneCode: true,
      phoneDigits: true,
      timezone: true,
    },
  },
  offer: { select: { id: true, code: true } },
  createdBy: PERSON,
  submittedBy: PERSON,
  decidedBy: PERSON,
  employee: { select: { id: true, employeeCode: true, employmentStatus: true } },
  requestedRole: { select: { id: true, name: true } },
  events: {
    orderBy: [{ at: 'asc' }, { id: 'asc' }] as Prisma.OnboardingEventOrderByWithRelationInput[],
    // actorId: who saved the case (BR-ONB-014: they do not approve it); never returned.
    select: { id: true, at: true, actorId: true, actorLabel: true, action: true, note: true },
  },
  // The document slots' files (O3); storage fields stay on the server.
  documents: { orderBy: { createdAt: 'asc' } as const, select: { slot: true, file: true } },
  // The joiner's own form (O2): its state only — the answers are read when HR fills the case from them.
  joiningForm: { select: FORM_SUMMARY },
} as const;

export type CaseRecord = Prisma.OnboardingGetPayload<{ select: typeof CASE }>;

const ROW = {
  id: true,
  code: true,
  status: true,
  step: true,
  name: true,
  joiningDate: true,
  locationId: true,
  offer: { select: { id: true, code: true } },
  createdBy: PERSON,
  updatedAt: true,
  joiningForm: { select: { status: true } },
} as const;

export interface CaseFilter {
  status?: string;
  locationId?: string;
  q?: string;
}

export interface NewCase {
  offerId: string | null;
  locationId: string;
  name: string;
  joiningDate: Date | null;
  draft: Draft;
  /** Q19 (hiring 5a-ii PR 4): verified pre-offer files linked into slots at the start — never copied. */
  reused?: { slot: string; fileId: string }[];
}

export interface CaseChange {
  draft: Draft;
  step: number;
  name: string;
  joiningDate: Date | null;
  locationId: string;
  requestedRoleId: string | null;
}

const json = (d: Draft) => d as unknown as Prisma.InputJsonValue;

@Injectable()
export class OnboardingRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  find(id: string) {
    return this.prisma.onboarding.findUnique({ where: { id }, select: CASE });
  }

  async list(f: CaseFilter, page: number, pageSize: number) {
    const where: Prisma.OnboardingWhereInput = {
      AND: [
        f.status ? { status: f.status as never } : { status: { not: 'DISCARDED' } },
        f.locationId ? { locationId: f.locationId } : {},
        f.q
          ? { OR: [{ name: { contains: f.q, mode: 'insensitive' } }, { code: { contains: f.q, mode: 'insensitive' } }] }
          : {},
      ],
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.onboarding.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: ROW,
      }),
      this.prisma.onboarding.count({ where }),
    ]);
    return { items, total };
  }

  /** Open cases (not discarded) for the tiles: status, step and joining date only. */
  openCases() {
    return this.prisma.onboarding.findMany({
      where: { status: { not: 'DISCARDED' } },
      select: { status: true, step: true, joiningDate: true },
    });
  }

  /** The offers among these that already have an open case. */
  async offersWithCase(offerIds: string[]): Promise<Set<string>> {
    if (!offerIds.length) return new Set();
    const rows = await this.prisma.onboarding.findMany({
      where: { offerId: { in: offerIds }, status: { not: 'DISCARDED' } },
      select: { offerId: true },
    });
    return new Set(rows.map((r) => r.offerId!));
  }

  openCaseForOffer(offerId: string) {
    return this.prisma.onboarding.findFirst({
      where: { offerId, status: { not: 'DISCARDED' } },
      select: { id: true, code: true },
    });
  }

  async roleExists(id: string): Promise<boolean> {
    return !!(await this.prisma.role.findUnique({ where: { id }, select: { id: true } }));
  }

  async create(c: NewCase, actor: AuditActor) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const saved = await tx.onboarding.create({
          data: {
            offerId: c.offerId,
            locationId: c.locationId,
            name: c.name,
            joiningDate: c.joiningDate,
            draft: json(c.draft),
            createdById: actor.id!,
            events: {
              create: {
                actorId: actor.id,
                actorLabel: actor.label,
                action: 'started',
                note: c.offerId ? 'From the offer' : 'By hand',
              },
            },
          },
          select: CASE,
        });
        await this.audit.record(
          {
            ...AUDIT,
            actor,
            action: 'onboarding.started',
            entityId: saved.id,
            after: { code: saved.code, offerId: c.offerId, locationId: c.locationId, prefilled: !!c.offerId },
          },
          tx,
        );
        if (!c.reused?.length) return saved;
        await tx.onboardingDocument.createMany({
          data: c.reused.map((r) => ({ onboardingId: saved.id, slot: r.slot, fileId: r.fileId })),
        });
        await this.event(tx, saved.id, actor, 'documents_reused', `${c.reused.length} from the pre-offer documents`);
        await this.audit.record(
          {
            ...AUDIT,
            actor,
            action: 'onboarding.documents_reused',
            entityId: saved.id,
            after: { documents: c.reused.map((r) => ({ slot: r.slot, fileId: r.fileId })) },
          },
          tx,
        );
        return tx.onboarding.findUniqueOrThrow({ where: { id: saved.id }, select: CASE });
      });
    } catch (e) {
      // Two people starting the same offer at once: the partial unique index (BR-ONB-001) lets one through.
      if ((e as { code?: string }).code === 'P2002') {
        throw conflict('onboarding.exists', 'An onboarding for this offer has just been started. Open it instead.');
      }
      throw e;
    }
  }

  save(before: CaseRecord, c: CaseChange, sections: string[], actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.onboarding.updateMany({
        where: { id: before.id, updatedAt: before.updatedAt },
        data: {
          draft: json(c.draft),
          step: c.step,
          name: c.name,
          joiningDate: c.joiningDate,
          locationId: c.locationId,
          requestedRoleId: c.requestedRoleId,
        },
      });
      if (count === 0) throw changed();
      const note = [sections.length ? `Steps: ${sections.join(', ')}` : null, `Step ${c.step} of 10`]
        .filter(Boolean)
        .join(' · ');
      await tx.onboardingEvent.create({
        data: { onboardingId: before.id, actorId: actor.id, actorLabel: actor.label, action: 'saved', note },
      });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'onboarding.saved',
          entityId: before.id,
          before: { step: before.step, locationId: before.locationId },
          after: { step: c.step, locationId: c.locationId, sections },
        },
        tx,
      );
      return tx.onboarding.findUniqueOrThrow({ where: { id: before.id }, select: CASE });
    });
  }

  /** The requested role with its grants (approval, BR-ONB-013 / BR-IAM-006). */
  role(id: string) {
    return this.prisma.role.findUnique({
      where: { id },
      select: { id: true, name: true, system: true, permissions: { select: { key: true } } },
    });
  }

  /** BR-ONB-010/015: DRAFT → PENDING_APPROVAL. `createEmployee` runs in the same transaction (employee + offer link);
      then the case's documents become the employee's (`adopt`) — read after the update has locked the case row, so
      an upload that committed meanwhile is included and a later one sees PENDING_APPROVAL and is refused. */
  submit(
    before: CaseRecord,
    createEmployee: (tx: Tx) => Promise<{ id: string; code: string }>,
    adopt: (tx: Tx, employeeId: string, fileIds: string[]) => Promise<number>,
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const employee = await createEmployee(tx);
      const { count } = await tx.onboarding.updateMany({
        where: { id: before.id, updatedAt: before.updatedAt, status: 'DRAFT' },
        data: { status: 'PENDING_APPROVAL', employeeId: employee.id, submittedById: actor.id, submittedAt: new Date() },
      });
      if (count === 0) throw changed();
      const docs = await tx.onboardingDocument.findMany({
        where: { onboardingId: before.id },
        select: { fileId: true },
      });
      await adopt(
        tx,
        employee.id,
        docs.map((d) => d.fileId),
      );
      await this.event(tx, before.id, actor, 'submitted', `Employee ${employee.code} created`);
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'onboarding.submitted',
          entityId: before.id,
          before: { status: 'DRAFT' },
          after: {
            status: 'PENDING_APPROVAL',
            employeeId: employee.id,
            employeeCode: employee.code,
            documents: docs.length,
          },
        },
        tx,
      );
      return tx.onboarding.findUniqueOrThrow({ where: { id: before.id }, select: CASE });
    });
  }

  /** BR-ONB-006: SENT_BACK → PENDING_APPROVAL; `replaceEmployee` writes the corrected record in the same transaction. */
  resubmit(before: CaseRecord, replaceEmployee: (tx: Tx) => Promise<void>, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.onboarding.updateMany({
        where: { id: before.id, updatedAt: before.updatedAt, status: 'SENT_BACK' },
        data: { status: 'PENDING_APPROVAL', submittedById: actor.id, submittedAt: new Date() },
      });
      if (count === 0) throw changed();
      await replaceEmployee(tx);
      await this.event(tx, before.id, actor, 'resubmitted', null);
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'onboarding.resubmitted',
          entityId: before.id,
          before: { status: 'SENT_BACK' },
          after: { status: 'PENDING_APPROVAL' },
        },
        tx,
      );
      return tx.onboarding.findUniqueOrThrow({ where: { id: before.id }, select: CASE });
    });
  }

  /** BR-ONB-005: approve (`also` activates the employee; the draft keeps only its settings) or send back (note). */
  decide(
    before: CaseRecord,
    d: { to: 'APPROVED' | 'SENT_BACK'; note: string | null; draft?: Draft; also?: (tx: Tx) => Promise<void> },
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.onboarding.updateMany({
        where: { id: before.id, updatedAt: before.updatedAt, status: 'PENDING_APPROVAL' },
        data: {
          status: d.to,
          decidedById: actor.id,
          decidedAt: new Date(),
          decisionNote: d.note,
          ...(d.draft ? { draft: json(d.draft) } : {}),
        },
      });
      if (count === 0) throw changed();
      if (d.also) await d.also(tx);
      // The employee record holds the joiner's answers now; the form keeps only its state (BR-ONB-003).
      if (d.to === 'APPROVED') await closeJoiningForm(tx, before.id, false);
      const action = d.to === 'APPROVED' ? 'approved' : 'sent_back';
      await this.event(tx, before.id, actor, action, d.note);
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: `onboarding.${action}`,
          entityId: before.id,
          before: { status: 'PENDING_APPROVAL' },
          after: { status: d.to, ...(d.note ? { note: d.note } : {}) },
        },
        tx,
      );
      return tx.onboarding.findUniqueOrThrow({ where: { id: before.id }, select: CASE });
    });
  }

  /** BR-ONB-009: the candidate backed out (Hiring withdrew the acceptance) — the offer's open DRAFT is discarded, in
      Hiring's transaction. A case already submitted cannot be here: Hiring refuses once an employee is linked.
      True when a draft was discarded. */
  async discardForOffer(tx: Tx, offerId: string, actor: AuditActor): Promise<boolean> {
    const open = await tx.onboarding.findFirst({
      where: { offerId, status: 'DRAFT' },
      select: { id: true },
    });
    if (!open) return false;
    await tx.onboarding.update({
      where: { id: open.id },
      data: { status: 'DISCARDED', draft: {}, requestedRoleId: null },
    });
    const unlinked = await this.unlinkPreOffer(tx, open.id);
    await closeJoiningForm(tx, open.id, true);
    await this.event(tx, open.id, actor, 'discarded', 'The candidate backed out (offer acceptance withdrawn)');
    await this.audit.record(
      {
        ...AUDIT,
        actor,
        action: 'onboarding.discarded',
        entityId: open.id,
        before: { status: 'DRAFT' },
        after: { status: 'DISCARDED', reason: 'offer_acceptance_withdrawn', preOfferUnlinked: unlinked },
      },
      tx,
    );
    return true;
  }

  /* ---------------------------------------------------------------- documents (O3) */

  /** A file into an empty slot of an open case. The case row is locked first, so the status checked is the one that
      commits (a submit waits for this, or this sees its PENDING_APPROVAL); `record` writes the file row in this
      transaction, owned by the case's employee once there is one (a sent-back case). Does not touch `updatedAt`:
      uploads never conflict with the wizard's saves. */
  attachDocument(
    onboardingId: string,
    slot: { slot: string; label: string },
    record: (tx: Tx, ownerEmployeeId: string | null) => Promise<{ id: string }>,
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const c = await this.lockOpen(tx, onboardingId);
      const taken = await tx.onboardingDocument.findUnique({
        where: { onboardingId_slot: { onboardingId, slot: slot.slot } },
        select: { fileId: true },
      });
      if (taken) {
        throw conflict('onboarding.document_exists', `${slot.label} is already uploaded. Remove it to upload another.`);
      }
      const file = await record(tx, c.employeeId);
      await tx.onboardingDocument.create({ data: { onboardingId, slot: slot.slot, fileId: file.id } });
      await this.event(tx, onboardingId, actor, 'document_added', slot.label);
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'onboarding.document_added',
          entityId: onboardingId,
          after: { slot: slot.slot, fileId: file.id },
        },
        tx,
      );
    });
  }

  /** Q19: a verified pre-offer file into an empty slot of an open case (locked as above), linked — not copied.
      `check` runs under the lock (the file is one of the case's offer's verified files); `adopt` gives it to the
      case's employee once there is one (a sent-back case). 409 when the slot is taken or the file is in another slot. */
  attachPreOffer(
    onboardingId: string,
    slot: { slot: string; label: string },
    fileId: string,
    check: (tx: Tx) => Promise<void>,
    adopt: (tx: Tx, employeeId: string) => Promise<unknown>,
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const c = await this.lockOpen(tx, onboardingId);
      await check(tx);
      const [taken, used] = await Promise.all([
        tx.onboardingDocument.findUnique({
          where: { onboardingId_slot: { onboardingId, slot: slot.slot } },
          select: { fileId: true },
        }),
        tx.onboardingDocument.findUnique({ where: { fileId }, select: { slot: true } }),
      ]);
      if (taken) {
        throw conflict('onboarding.document_exists', `${slot.label} is already uploaded. Remove it to use another.`);
      }
      if (used)
        throw conflict('onboarding.pre_offer_used', 'This file is already in another document of this onboarding');
      await tx.onboardingDocument.create({ data: { onboardingId, slot: slot.slot, fileId } });
      if (c.employeeId) await adopt(tx, c.employeeId);
      await this.event(tx, onboardingId, actor, 'document_added', `${slot.label} (from the pre-offer documents)`);
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'onboarding.document_added',
          entityId: onboardingId,
          after: { slot: slot.slot, fileId, from: 'pre_offer' },
        },
        tx,
      );
    });
  }

  /** Empties a slot of an open case (locked as above). `remove` runs last — the file row, then its bytes — so if the
      bytes cannot be deleted nothing changes. 404 document.not_found when the slot is empty. */
  detachDocument(
    onboardingId: string,
    slot: { slot: string; label: string },
    remove: (tx: Tx, file: StoredFile) => Promise<void>,
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockOpen(tx, onboardingId);
      const where = { onboardingId_slot: { onboardingId, slot: slot.slot } };
      const doc = await tx.onboardingDocument.findUnique({ where, select: { file: true } });
      if (!doc) throw notFound('document');
      await tx.onboardingDocument.delete({ where });
      await this.event(tx, onboardingId, actor, 'document_removed', slot.label);
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'onboarding.document_removed',
          entityId: onboardingId,
          before: { slot: slot.slot, fileId: doc.file.id },
        },
        tx,
      );
      await remove(tx, doc.file);
    });
  }

  /** Discarded cases that still have files (the purge job), oldest first. */
  discardedWithDocuments(take: number) {
    return this.prisma.onboarding.findMany({
      where: { status: 'DISCARDED', documents: { some: {} } },
      orderBy: { updatedAt: 'asc' },
      take,
      select: { id: true, documents: { select: { slot: true } } },
    });
  }

  /** One file of a discarded case: the link, then `remove` (row, then bytes). False when it is already gone (a job
      run twice). */
  purgeDocument(onboardingId: string, slot: string, remove: (tx: Tx, file: StoredFile) => Promise<void>) {
    return this.prisma.$transaction(async (tx) => {
      const doc = await tx.onboardingDocument.findFirst({
        where: { onboardingId, slot, onboarding: { status: 'DISCARDED' } },
        select: { file: true },
      });
      if (!doc) return false;
      const { count } = await tx.onboardingDocument.deleteMany({ where: { onboardingId, slot } });
      if (count === 0) return false;
      await remove(tx, doc.file);
      return true;
    });
  }

  /** History and audit for the files deleted after a discard. */
  async documentsPurged(onboardingId: string, count: number, actor: AuditActor) {
    await this.prisma.$transaction(async (tx) => {
      await this.event(tx, onboardingId, actor, 'documents_deleted', `${count} uploaded document(s) deleted`);
      await this.audit.record(
        { ...AUDIT, actor, action: 'onboarding.documents_deleted', entityId: onboardingId, after: { count } },
        tx,
      );
    });
  }

  /** D10: a discarded case lets go of the pre-offer files it reused — the link only; hiring keeps the file until its
      own retention (Q20). The case's own uploads are deleted by the purge job. */
  private async unlinkPreOffer(tx: Tx, onboardingId: string): Promise<number> {
    const { count } = await tx.onboardingDocument.deleteMany({
      where: { onboardingId, file: { purpose: 'PREOFFER_DOCUMENT' } },
    });
    return count;
  }

  /** Locks the case row and checks it is still open (404 / 409 onboarding.not_editable). */
  private async lockOpen(tx: Tx, onboardingId: string) {
    const [c] = await tx.$queryRaw<{ status: CaseStatus; employeeId: string | null }[]>`
      SELECT status::text AS status, employee_id AS "employeeId"
      FROM onboardings WHERE id = ${onboardingId}::uuid FOR UPDATE`;
    if (!c) throw notFound('onboarding');
    assertEditable(c.status);
    return c;
  }

  private event(tx: Tx, onboardingId: string, actor: AuditActor, action: string, note: string | null) {
    return tx.onboardingEvent.create({
      data: { onboardingId, actorId: actor.id, actorLabel: actor.label, action, note },
    });
  }

  /** Discard: the case stays (history, audit) but its answers are wiped. */
  discard(before: CaseRecord, reason: string | null, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.onboarding.updateMany({
        where: { id: before.id, updatedAt: before.updatedAt, status: 'DRAFT' },
        data: { status: 'DISCARDED', draft: {}, requestedRoleId: null },
      });
      if (count === 0) throw changed();
      const unlinked = await this.unlinkPreOffer(tx, before.id);
      await closeJoiningForm(tx, before.id, true);
      await tx.onboardingEvent.create({
        data: {
          onboardingId: before.id,
          actorId: actor.id,
          actorLabel: actor.label,
          action: 'discarded',
          note: reason,
        },
      });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'onboarding.discarded',
          entityId: before.id,
          before: { status: before.status },
          after: { status: 'DISCARDED', preOfferUnlinked: unlinked },
        },
        tx,
      );
    });
  }
}

const changed = () => conflict('onboarding.changed', 'This onboarding was changed by someone else. Reload it.');

type Tx = Prisma.TransactionClient;
