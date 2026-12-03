import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';
import type { DocSlot } from '../domain/document.rules.js';
import type { HiringScope } from '../domain/job-scope.js';
import { applicationInScope } from './job-scope.where.js';
import { PERSON } from './requisitions.repository.js';

export const DOC_REQUEST = {
  id: true,
  status: true,
  dueDate: true,
  sentAt: true,
  sentBy: PERSON,
  waivedReason: true,
  waivedAt: true,
  waivedBy: PERSON,
  createdAt: true,
  updatedAt: true,
  items: {
    select: { key: true, label: true, hint: true, required: true, status: true, note: true },
    orderBy: { position: 'asc' },
  },
} as const satisfies Prisma.DocRequestSelect;

export type DocRequestRecord = Prisma.DocRequestGetPayload<{ select: typeof DOC_REQUEST }>;

/** An application as the documents rules need it, with its request (if any). */
const FOR_DOCUMENTS = {
  id: true,
  stage: true,
  exit: true,
  candidate: { select: { id: true, name: true } },
  offer: { select: { id: true } },
  docRequest: { select: DOC_REQUEST },
  job: {
    select: {
      id: true,
      code: true,
      requisition: {
        select: { title: true, location: { select: { id: true, name: true, timezone: true, template: true } } },
      },
    },
  },
} as const satisfies Prisma.ApplicationSelect;

export type DocumentsApplication = Prisma.ApplicationGetPayload<{ select: typeof FOR_DOCUMENTS }>;

const AUDIT = { module: 'Hiring', entityType: 'doc_request' } as const;

/* The only place the hiring module touches Prisma for pre-offer documents (step 5a-i). Reads go through the BR-HIR-022
   scope of the application; every write runs in a transaction with its audit row, guarded against concurrent edits. */
@Injectable()
export class DocumentsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The application with its documents request, if the caller may see it (BR-HIR-022). */
  application(id: string, scope: HiringScope) {
    return this.prisma.application.findFirst({
      where: { AND: [{ id }, applicationInScope(scope)] },
      select: FOR_DOCUMENTS,
    });
  }

  /** BR-HIR-024: a new request with the country's checklist. */
  create(applicationId: string, dueDate: Date, checklist: readonly DocSlot[], actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const id = await this.insert(tx, applicationId, dueDate, checklist, actor);
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'doc_request.requested',
          entityId: id,
          after: { applicationId, status: 'REQUESTED', dueDate: dueDate.toISOString().slice(0, 10) },
        },
        tx,
      );
      return tx.docRequest.findUniqueOrThrow({ where: { id }, select: DOC_REQUEST });
    });
  }

  /** BR-HIR-024: ask again — same request, new "send by" date and sent time. */
  requestAgain(before: DocRequestRecord, dueDate: Date, actor: AuditActor) {
    return this.change(before, { dueDate, sentAt: new Date(), sentById: actor.id! }, actor, {
      action: 'doc_request.requested_again',
      before: { dueDate: before.dueDate.toISOString().slice(0, 10) },
      after: { dueDate: dueDate.toISOString().slice(0, 10) },
    });
  }

  /** BR-HIR-025: skip the check. With no request yet, one is made first (frontend waiveDocs). */
  waive(
    applicationId: string,
    before: DocRequestRecord | null,
    reason: string,
    dueDate: Date,
    checklist: readonly DocSlot[],
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const data = { status: 'WAIVED' as const, waivedReason: reason, waivedById: actor.id!, waivedAt: new Date() };
      let id: string;
      if (before) {
        await this.guardedUpdate(tx, before, data);
        id = before.id;
      } else {
        id = await this.insert(tx, applicationId, dueDate, checklist, actor);
        await tx.docRequest.update({ where: { id }, data });
      }
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'doc_request.waived',
          entityId: id,
          before: { status: before?.status ?? null },
          after: { status: 'WAIVED', reason },
        },
        tx,
      );
      return tx.docRequest.findUniqueOrThrow({ where: { id }, select: DOC_REQUEST });
    });
  }

  /** BR-HIR-025: a waived or declined request is asked for again. */
  reopen(before: DocRequestRecord, actor: AuditActor) {
    return this.change(before, { status: 'REQUESTED', waivedReason: null, waivedById: null, waivedAt: null }, actor, {
      action: 'doc_request.reopened',
      before: { status: before.status },
      after: { status: 'REQUESTED' },
    });
  }

  /* ---------------------------------------------------------------- helpers */

  private async insert(
    tx: Prisma.TransactionClient,
    applicationId: string,
    dueDate: Date,
    checklist: readonly DocSlot[],
    actor: AuditActor,
  ): Promise<string> {
    const { id } = await tx.docRequest
      .create({
        data: {
          applicationId,
          dueDate,
          sentAt: new Date(),
          sentById: actor.id!,
          items: { createMany: { data: checklist.map((s, position) => ({ ...s, position })) } },
        },
        select: { id: true },
      })
      .catch((e: unknown) => {
        if ((e as { code?: string }).code === 'P2002') {
          throw conflict('doc_request.changed', 'Documents were just requested by someone else. Reload and try again.');
        }
        throw e;
      });
    return id;
  }

  private change(
    before: DocRequestRecord,
    data: Prisma.DocRequestUncheckedUpdateManyInput,
    actor: AuditActor,
    audit: { action: string; before: Prisma.InputJsonObject; after: Prisma.InputJsonObject },
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.guardedUpdate(tx, before, data);
      await this.audit.record({ ...AUDIT, actor, entityId: before.id, ...audit }, tx);
      return tx.docRequest.findUniqueOrThrow({ where: { id: before.id }, select: DOC_REQUEST });
    });
  }

  private async guardedUpdate(
    tx: Prisma.TransactionClient,
    before: DocRequestRecord,
    data: Prisma.DocRequestUncheckedUpdateManyInput,
  ) {
    const { count } = await tx.docRequest.updateMany({ where: { id: before.id, updatedAt: before.updatedAt }, data });
    if (count === 0) {
      throw conflict('doc_request.changed', 'This request was changed by someone else. Reload it and try again.');
    }
  }
}
