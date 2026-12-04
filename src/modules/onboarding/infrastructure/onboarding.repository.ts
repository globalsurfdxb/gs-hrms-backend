import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';
import type { Draft } from '../domain/onboarding-draft.js';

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
  location: { select: { id: true, name: true, template: true, currency: true, phoneCode: true, phoneDigits: true } },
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
        return saved;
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

  /** BR-ONB-010/015: DRAFT → PENDING_APPROVAL. `createEmployee` runs in the same transaction (employee + offer link). */
  submit(before: CaseRecord, createEmployee: (tx: Tx) => Promise<{ id: string; code: string }>, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const employee = await createEmployee(tx);
      const { count } = await tx.onboarding.updateMany({
        where: { id: before.id, updatedAt: before.updatedAt, status: 'DRAFT' },
        data: { status: 'PENDING_APPROVAL', employeeId: employee.id, submittedById: actor.id, submittedAt: new Date() },
      });
      if (count === 0) throw changed();
      await this.event(tx, before.id, actor, 'submitted', `Employee ${employee.code} created`);
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'onboarding.submitted',
          entityId: before.id,
          before: { status: 'DRAFT' },
          after: { status: 'PENDING_APPROVAL', employeeId: employee.id, employeeCode: employee.code },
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
      Hiring's transaction. A case already submitted cannot be here: Hiring refuses once an employee is linked. */
  async discardForOffer(tx: Tx, offerId: string, actor: AuditActor) {
    const open = await tx.onboarding.findFirst({
      where: { offerId, status: 'DRAFT' },
      select: { id: true },
    });
    if (!open) return;
    await tx.onboarding.update({
      where: { id: open.id },
      data: { status: 'DISCARDED', draft: {}, requestedRoleId: null },
    });
    await this.event(tx, open.id, actor, 'discarded', 'The candidate backed out (offer acceptance withdrawn)');
    await this.audit.record(
      {
        ...AUDIT,
        actor,
        action: 'onboarding.discarded',
        entityId: open.id,
        before: { status: 'DRAFT' },
        after: { status: 'DISCARDED', reason: 'offer_acceptance_withdrawn' },
      },
      tx,
    );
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
        { ...AUDIT, actor, action: 'onboarding.discarded', entityId: before.id, before: { status: before.status } },
        tx,
      );
    });
  }
}

const changed = () => conflict('onboarding.changed', 'This onboarding was changed by someone else. Reload it.');

type Tx = Prisma.TransactionClient;
