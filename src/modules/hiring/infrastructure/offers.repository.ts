import { Injectable } from '@nestjs/common';
import { AuditService, SYSTEM_ACTOR, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { OfferStatus, Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';
import { nextUtcDay } from '../../../shared/time/calendar-day.js';
import type { PipelineChange } from '../domain/application.rules.js';
import type { HiringScope } from '../domain/job-scope.js';
import type { JobFill } from '../domain/offer.rules.js';
import { ApplicationsRepository } from './applications.repository.js';
import { applicationInScope } from './job-scope.where.js';
import { PERSON } from './requisitions.repository.js';

/** What the rules, the list and the letter need from the application behind an offer. */
const OFFER_APPLICATION = {
  select: {
    id: true,
    stage: true,
    exit: true,
    exitFrom: true,
    updatedAt: true,
    candidate: { select: { id: true, name: true } },
    job: {
      select: {
        id: true,
        code: true,
        status: true,
        filled: true,
        updatedAt: true,
        description: true,
        recruiterId: true,
        recruiter: PERSON,
        requisition: {
          select: {
            title: true,
            positions: true,
            budgetMax: true,
            employmentType: true,
            hiringManagerId: true,
            hiringManager: PERSON,
            department: { select: { name: true } },
          },
        },
      },
    },
  },
} as const satisfies Prisma.ApplicationDefaultArgs;

export const OFFER = {
  id: true,
  code: true,
  status: true,
  currency: true,
  total: true,
  overBudget: true,
  joiningDate: true,
  probationMonths: true,
  expiryDate: true,
  letterAt: true,
  letterEdited: true,
  letterTemplate: true,
  sentAt: true,
  sentBy: PERSON,
  linkIssuedAt: true,
  viewedAt: true,
  downloadedAt: true,
  signedName: true,
  signedAt: true,
  respondedAt: true,
  respondedVia: true,
  responseNote: true,
  declineReason: true,
  employeeId: true,
  employee: PERSON,
  createdBy: PERSON,
  createdAt: true,
  updatedAt: true,
  company: { select: { id: true, name: true, shortCode: true } },
  location: { select: { id: true, name: true, city: true, timezone: true, template: true } },
  application: OFFER_APPLICATION,
} as const satisfies Prisma.OfferSelect;

/** The detail adds what only one offer's page shows: the salary lines, the letter and the timeline. */
const OFFER_DETAIL = {
  ...OFFER,
  lines: { select: { label: true, amount: true }, orderBy: { position: 'asc' } },
  letterHtml: true,
  letterSignatoryName: true,
  letterSignatoryTitle: true,
  events: { select: { id: true, at: true, actorLabel: true, text: true }, orderBy: { at: 'asc' } },
} as const satisfies Prisma.OfferSelect;

export type OfferRecord = Prisma.OfferGetPayload<{ select: typeof OFFER }>;
export type OfferDetailRecord = Prisma.OfferGetPayload<{ select: typeof OFFER_DETAIL }>;

/** What creating an offer needs from the application: the rules, the job's company, location, currency and budget,
    and whether the documents are cleared (BR-HIR-011). */
const FOR_OFFER = {
  id: true,
  stage: true,
  exit: true,
  offer: { select: { id: true } },
  docRequest: { select: { status: true } },
  job: {
    select: {
      status: true,
      requisition: {
        select: {
          companyId: true,
          budgetMax: true,
          currency: true,
          location: { select: { id: true, timezone: true, template: true } },
        },
      },
    },
  },
} as const satisfies Prisma.ApplicationSelect;

export type OfferingApplication = Prisma.ApplicationGetPayload<{ select: typeof FOR_OFFER }>;

export interface OfferFilter {
  status?: OfferStatus;
  locationId?: string;
  jobId?: string;
  applicationId?: string;
  q?: string;
}

export interface NewOffer {
  applicationId: string;
  companyId: string;
  locationId: string;
  currency: string;
  total: string;
  overBudget: boolean;
  joiningDate: Date;
  expiryDate: Date;
  probationMonths: number;
  lines: { label: string; amount: string }[];
}

/** One offer change: the new fields, its timeline line and its audit row; on an answer also the pipeline change and,
    on a hire or a back-out, the job's filled count. */
export interface OfferChange {
  to: OfferStatus;
  data: Prisma.OfferUncheckedUpdateManyInput;
  event: string;
  audit: { action: string; after?: Prisma.InputJsonObject; ip?: string };
  application?: { change: PipelineChange; action: string };
  job?: { before: JobFill; after: JobFill; history: { byActor: string; bySystem: string | null } };
  /** More work in the same transaction (withdraw acceptance: other modules' listeners, BR-ONB-009). */
  also?: (tx: Prisma.TransactionClient) => Promise<void>;
}

const AUDIT = { module: 'Hiring', entityType: 'offer' } as const;

/* The only place the hiring module touches Prisma for offers. Reads go through the BR-HIR-022 scope of the application
   behind the offer (security rule 8). Every write runs in one transaction with its timeline line and audit row — and,
   when the candidate answers, the application's stage change and the job's filled count (BR-HIR-013) — guarded
   against concurrent edits (409). Salary amounts never go into the audit log (Q8). */
@Injectable()
export class OffersRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly applications: ApplicationsRepository,
  ) {}

  async list(scope: HiringScope, f: OfferFilter, page: number, pageSize: number) {
    const q = f.q?.trim();
    const where: Prisma.OfferWhereInput = {
      AND: [
        { application: applicationInScope(scope) },
        f.status ? { status: f.status } : {},
        f.locationId ? { locationId: f.locationId } : {},
        f.applicationId ? { applicationId: f.applicationId } : {},
        f.jobId ? { application: { jobId: f.jobId } } : {},
        q
          ? {
              OR: [
                { code: { contains: q, mode: 'insensitive' } },
                { application: { candidate: { name: { contains: q, mode: 'insensitive' } } } },
              ],
            }
          : {},
      ],
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.offer.findMany({
        where,
        select: OFFER,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.offer.count({ where }),
    ]);
    return { items, total };
  }

  /** The Offers page tiles, over the offers and applications the caller may see. */
  async summary(scope: HiringScope, locationId?: string) {
    const offers: Prisma.OfferWhereInput = {
      AND: [{ application: applicationInScope(scope) }, locationId ? { locationId } : {}],
    };
    const [total, sent, expired, accepted, acceptedNotOnboarded, waiting] = await this.prisma.$transaction([
      this.prisma.offer.count({ where: offers }),
      this.prisma.offer.count({ where: { AND: [offers, { status: 'SENT' }] } }),
      this.prisma.offer.count({ where: { AND: [offers, { status: 'EXPIRED' }] } }),
      this.prisma.offer.count({ where: { AND: [offers, { status: 'ACCEPTED' }] } }),
      this.prisma.offer.count({ where: { AND: [offers, { status: 'ACCEPTED', employeeId: null }] } }),
      this.prisma.application.count({
        where: {
          AND: [
            applicationInScope(scope),
            { stage: 'OFFER', exit: null, offer: { is: null } },
            locationId ? { job: { requisition: { locationId } } } : {},
          ],
        },
      }),
    ]);
    return { total, sent, expired, accepted, acceptedNotOnboarded, waitingForOffer: waiting };
  }

  findVisible(id: string, scope: HiringScope) {
    return this.prisma.offer.findFirst({
      where: { AND: [{ id }, { application: applicationInScope(scope) }] },
      select: OFFER_DETAIL,
    });
  }

  /** BR-HIR-050, the hourly expiry run (system, no caller scope): SENT offers whose expiry date may have passed in some
      location — a day of margin covers every timezone; the service applies each location's own date. Oldest first. */
  dueForExpiry(now: Date, take = 200) {
    return this.prisma.offer.findMany({
      where: { status: 'SENT', expiryDate: { lt: nextUtcDay(now) } },
      select: OFFER_DETAIL,
      orderBy: [{ expiryDate: 'asc' }, { id: 'asc' }],
      take,
    });
  }

  /** The offer behind a candidate link (step 6b): looked up by the token's hash only — there is no caller scope. */
  findByLinkHash(linkTokenHash: string) {
    return this.prisma.offer.findUnique({ where: { linkTokenHash }, select: OFFER_DETAIL });
  }

  /** The signature image (drawn, typed or uploaded), only for building the signed letter (never in a response). */
  async signature(offerId: string): Promise<Buffer | null> {
    const row = await this.prisma.offer.findUnique({ where: { id: offerId }, select: { signature: true } });
    return row?.signature ? Buffer.from(row.signature) : null;
  }

  /** The candidate opened or downloaded the letter on the link: the first time sets the date and adds a timeline line;
      every time is audited (security.md §5). `updatedAt` is kept, so HR's open page is not made stale by it. */
  recordLinkActivity(o: OfferDetailRecord, kind: 'viewed' | 'downloaded', actor: AuditActor, ip?: string) {
    return this.prisma.$transaction(async (tx) => {
      const field = kind === 'viewed' ? 'viewedAt' : 'downloadedAt';
      if (o.status === 'SENT' && o[field] === null) {
        const { count } = await tx.offer.updateMany({
          // Only on the row as read: never moves updatedAt back after a concurrent HR change (that open is then not
          // stamped — the next one is).
          where: { id: o.id, status: 'SENT', [field]: null, updatedAt: o.updatedAt },
          data: { [field]: new Date(), updatedAt: o.updatedAt },
        });
        if (count === 1) {
          const text = kind === 'viewed' ? 'Candidate opened the letter' : 'Candidate downloaded the letter';
          await tx.offerEvent.create({ data: { offerId: o.id, actorId: null, actorLabel: actor.label, text } });
        }
      }
      const action = kind === 'viewed' ? 'offer.link_viewed' : 'offer.link_downloaded';
      await this.audit.record({ ...AUDIT, actor, action, entityId: o.id, after: { status: o.status }, ip }, tx);
    });
  }

  /** The application to make an offer for, if the caller may see it (BR-HIR-022). */
  application(id: string, scope: HiringScope) {
    return this.prisma.application.findFirst({
      where: { AND: [{ id }, applicationInScope(scope)] },
      select: FOR_OFFER,
    });
  }

  /** A company that may issue a letter in a location: active, tied to that location or to every location. */
  letterCompany(id: string, locationId: string) {
    return this.prisma.company.findFirst({
      where: { id, status: 'ACTIVE', OR: [{ locationId }, { locationId: null }] },
      select: { id: true, name: true, shortCode: true },
    });
  }

  /** A salary view (security.md §7: views of salary records are audited). */
  recordSalaryView(offerId: string, actor: AuditActor) {
    return this.audit.record({ ...AUDIT, actor, action: 'offer.salary_viewed', entityId: offerId });
  }

  /** The letter PDF was downloaded by HR (it carries the salary table — security.md §7). */
  recordLetterDownload(offerId: string, actor: AuditActor) {
    return this.audit.record({ ...AUDIT, actor, action: 'offer.letter_downloaded', entityId: offerId });
  }

  /** A list page that showed package totals: one row naming the offers shown (ids only, no amounts). */
  recordSalaryListView(offerIds: string[], actor: AuditActor) {
    return this.audit.record({ ...AUDIT, actor, action: 'offer.salary_list_viewed', after: { offerIds } });
  }

  /* ---------------------------------------------------------------- writes */

  /** BR-HIR-011: a new DRAFT offer with its lines and first timeline line. One per application (unique, D6). */
  create(o: NewOffer, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const { lines, ...data } = o;
      const { id, code } = await tx.offer
        .create({
          data: {
            ...data,
            createdById: actor.id!,
            lines: { createMany: { data: lines.map((l, position) => ({ ...l, position })) } },
          },
          select: { id: true, code: true },
        })
        .catch((e: unknown) => {
          if ((e as { code?: string }).code === 'P2002') {
            throw conflict('offer.exists', 'This candidate already has an offer for this job');
          }
          throw e;
        });
      await tx.offerEvent.create({
        data: { offerId: id, actorId: actor.id, actorLabel: actor.label, text: `Offer ${code} created` },
      });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'offer.created',
          entityId: id,
          after: {
            applicationId: o.applicationId,
            status: 'DRAFT',
            currency: o.currency,
            lines: o.lines.length,
            overBudget: o.overBudget,
            joiningDate: o.joiningDate.toISOString().slice(0, 10),
            expiryDate: o.expiryDate.toISOString().slice(0, 10),
            probationMonths: o.probationMonths,
          },
        },
        tx,
      );
      return tx.offer.findUniqueOrThrow({ where: { id }, select: OFFER_DETAIL });
    });
  }

  /** Applies one offer change (BR-HIR-012/013/027/028) and everything it brings with it, in one transaction. */
  change(before: OfferDetailRecord, c: OfferChange, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.offer.updateMany({
        where: { id: before.id, updatedAt: before.updatedAt, status: before.status },
        data: { ...c.data, status: c.to },
      });
      if (count === 0) {
        throw conflict('offer.changed', 'This offer was changed by someone else. Reload it and try again.');
      }
      await tx.offerEvent.create({
        data: { offerId: before.id, actorId: actor.id, actorLabel: actor.label, text: c.event },
      });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: c.audit.action,
          entityId: before.id,
          before: { status: before.status },
          after: { status: c.to, ...c.audit.after },
          ip: c.audit.ip,
        },
        tx,
      );
      if (c.application) {
        await this.applications.applyChange(tx, before.application, c.application.change, c.application.action, actor);
      }
      if (c.job) await this.fill(tx, before.application.job, c.job, actor);
      if (c.also) await c.also(tx);
      return tx.offer.findUniqueOrThrow({ where: { id: before.id }, select: OFFER_DETAIL });
    });
  }

  /** BR-HIR-013: the job's filled count and status, its History lines and audit row. Guarded by the values read. */
  private async fill(
    tx: Prisma.TransactionClient,
    job: { id: string; updatedAt: Date },
    j: NonNullable<OfferChange['job']>,
    actor: AuditActor,
  ) {
    const { count } = await tx.job.updateMany({
      where: { id: job.id, filled: j.before.filled, status: j.before.status },
      data: { filled: j.after.filled, status: j.after.status },
    });
    if (count === 0) throw conflict('job.changed', 'The job was changed by someone else. Reload it and try again.');
    await tx.jobEvent.create({
      data: { jobId: job.id, actorId: actor.id, actorLabel: actor.label, text: j.history.byActor },
    });
    if (j.history.bySystem) {
      await tx.jobEvent.create({
        data: { jobId: job.id, actorId: null, actorLabel: SYSTEM_ACTOR.label, text: j.history.bySystem },
      });
    }
    await this.audit.record(
      {
        module: 'Hiring',
        entityType: 'job',
        actor,
        action: 'job.filled_changed',
        entityId: job.id,
        before: { filled: j.before.filled, status: j.before.status },
        after: { filled: j.after.filled, status: j.after.status },
      },
      tx,
    );
  }
}
