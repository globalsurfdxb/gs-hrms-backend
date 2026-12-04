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
  submittedAt: true,
  decidedAt: true,
  decisionNote: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  location: { select: { id: true, name: true, template: true, currency: true, phoneCode: true, phoneDigits: true } },
  offer: { select: { id: true, code: true } },
  createdBy: PERSON,
  events: {
    orderBy: [{ at: 'asc' }, { id: 'asc' }] as Prisma.OnboardingEventOrderByWithRelationInput[],
    select: { id: true, at: true, actorLabel: true, action: true, note: true },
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
