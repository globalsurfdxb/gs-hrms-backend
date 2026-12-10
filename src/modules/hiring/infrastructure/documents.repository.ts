import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { DocRequestStatus, Prisma, StoredFile } from '../../../generated/prisma/client.js';
import { conflict, notFound } from '../../../shared/errors/app-error.js';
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
  linkIssuedAt: true,
  openedAt: true,
  submittedAt: true,
  willingAt: true,
  declineReason: true,
  declinedAt: true,
  verifiedAt: true,
  verifiedBy: PERSON,
  refName: true,
  refDesignation: true,
  refPhone: true,
  refStatus: true,
  refNote: true,
  refVerifiedAt: true,
  refVerifiedBy: PERSON,
  filesPurgedAt: true,
  createdAt: true,
  updatedAt: true,
  items: {
    select: {
      key: true,
      label: true,
      hint: true,
      required: true,
      status: true,
      note: true,
      verifiedAt: true,
      files: {
        select: {
          createdAt: true,
          file: { select: { id: true, originalName: true, sizeBytes: true, contentType: true } },
        },
        orderBy: { createdAt: 'asc' },
      },
    },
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

/** A request found by its link, with what the candidate's page and the link rules need. */
const FOR_LINK = {
  ...DOC_REQUEST,
  application: {
    select: {
      id: true,
      stage: true,
      exit: true,
      offer: { select: { id: true } },
      candidate: { select: { name: true } },
      job: {
        select: {
          requisition: {
            select: {
              title: true,
              company: { select: { name: true } },
              location: { select: { name: true, timezone: true } },
            },
          },
        },
      },
    },
  },
} as const satisfies Prisma.DocRequestSelect;

export type DocLinkRecord = Prisma.DocRequestGetPayload<{ select: typeof FOR_LINK }>;

/** A request's state as read under its row lock (a candidate's change). */
export type LockedDocRequest = Prisma.DocRequestGetPayload<{
  select: {
    id: true;
    status: true;
    willingAt: true;
    refName: true;
    refDesignation: true;
    refPhone: true;
    items: { select: { key: true; label: true; required: true; status: true; _count: { select: { files: true } } } };
  };
}>;

export interface DraftChange {
  willingAt?: Date | null;
  refName?: string | null;
  refDesignation?: string | null;
  refPhone?: string | null;
}

const AUDIT = { module: 'Hiring', entityType: 'doc_request' } as const;

type Tx = Prisma.TransactionClient;

/* The only place the hiring module touches Prisma for pre-offer documents (steps 5a-i, 5a-ii). Reads go through the
   BR-HIR-022 scope of the application; every write runs in a transaction with its audit row. HR's writes are guarded
   by updatedAt; the candidate's (link) writes lock the request row and re-check the rules under the lock, so an
   autosave never conflicts with itself. */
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

  /** BR-HIR-024: a new request with the country's checklist and the candidate's link. */
  create(applicationId: string, dueDate: Date, checklist: readonly DocSlot[], tokenHash: string, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const id = await this.insert(tx, applicationId, dueDate, checklist, actor, tokenHash);
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'doc_request.requested',
          entityId: id,
          after: { applicationId, status: 'REQUESTED', dueDate: dueDate.toISOString().slice(0, 10), link: 'issued' },
        },
        tx,
      );
      return tx.docRequest.findUniqueOrThrow({ where: { id }, select: DOC_REQUEST });
    });
  }

  /** BR-HIR-024: ask again — same request and answers, new "send by" date and a new link (the old one stops). */
  requestAgain(before: DocRequestRecord, dueDate: Date, tokenHash: string, actor: AuditActor) {
    const now = new Date();
    return this.change(
      before,
      { dueDate, sentAt: now, sentById: actor.id!, linkTokenHash: tokenHash, linkIssuedAt: now },
      actor,
      {
        action: 'doc_request.requested_again',
        before: { dueDate: before.dueDate.toISOString().slice(0, 10) },
        after: { dueDate: dueDate.toISOString().slice(0, 10), link: 'issued' },
      },
    );
  }

  /** BR-HIR-025: skip the check. With no request yet, one is made first (frontend waiveDocs). The link stops. */
  waive(
    applicationId: string,
    before: DocRequestRecord | null,
    reason: string,
    dueDate: Date,
    checklist: readonly DocSlot[],
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const data = {
        status: 'WAIVED' as const,
        waivedReason: reason,
        waivedById: actor.id!,
        waivedAt: new Date(),
        linkTokenHash: null,
      };
      let id: string;
      if (before) {
        await this.guardedUpdate(tx, before, data);
        id = before.id;
      } else {
        id = await this.insert(tx, applicationId, dueDate, checklist, actor, null);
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

  /** BR-HIR-025: a waived or declined request is asked for again, with a new link. Files and answers stay. */
  reopen(before: DocRequestRecord, tokenHash: string, actor: AuditActor) {
    const now = new Date();
    return this.change(
      before,
      {
        status: 'REQUESTED',
        waivedReason: null,
        waivedById: null,
        waivedAt: null,
        declineReason: null,
        declinedAt: null,
        sentAt: now,
        sentById: actor.id!,
        linkTokenHash: tokenHash,
        linkIssuedAt: now,
      },
      actor,
      {
        action: 'doc_request.reopened',
        before: { status: before.status },
        after: { status: 'REQUESTED', link: 'issued' },
      },
    );
  }

  /* ------------------------------------------------------- the candidate's link (step 5a-ii, actor = candidate) */

  findByLinkHash(tokenHash: string) {
    return this.prisma.docRequest.findUnique({ where: { linkTokenHash: tokenHash }, select: FOR_LINK });
  }

  /** Every open of the link is audited with the IP; the first moves REQUESTED to OPENED. */
  recordOpened(r: DocLinkRecord, actor: AuditActor, ip?: string) {
    return this.prisma.$transaction(async (tx) => {
      let status = r.status;
      if (r.status === 'REQUESTED') {
        const { count } = await tx.docRequest.updateMany({
          where: { id: r.id, status: 'REQUESTED' },
          data: { status: 'OPENED', openedAt: r.openedAt ?? new Date() },
        });
        if (count === 1) status = 'OPENED';
      }
      await this.audit.record(
        { ...AUDIT, actor, action: 'doc_request.link_viewed', entityId: r.id, after: { status }, ip },
        tx,
      );
    });
  }

  /** The candidate's answers (willing, referral). Audited by field name only — never the values. */
  saveDraft(
    requestId: string,
    check: (r: LockedDocRequest) => void,
    data: DraftChange,
    actor: AuditActor,
    ip?: string,
  ) {
    return this.locked(requestId, check, async (tx) => {
      await tx.docRequest.update({ where: { id: requestId }, data });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'doc_request.draft_saved',
          entityId: requestId,
          after: { fields: Object.keys(data) },
          ip,
        },
        tx,
      );
    });
  }

  /** A file on an item: the file row (`record`), the link to the item, the item's new status, audit. */
  addFile(
    requestId: string,
    itemKey: string,
    check: (r: LockedDocRequest) => void,
    record: (tx: Tx) => Promise<{ id: string }>,
    itemStatus: (fileCount: number) => 'PENDING' | 'RECEIVED',
    actor: AuditActor,
    ip?: string,
  ) {
    return this.locked(requestId, check, async (tx, r) => {
      const item = r.items.find((i) => i.key === itemKey)!;
      const file = await record(tx);
      await tx.docFile.create({ data: { requestId, itemKey, fileId: file.id } });
      await tx.docItem.update({
        where: { requestId_key: { requestId, key: itemKey } },
        data: { status: itemStatus(item._count.files + 1) },
      });
      await tx.docRequest.update({ where: { id: requestId }, data: { updatedAt: new Date() } });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'doc_request.file_added',
          entityId: requestId,
          after: { itemKey, fileId: file.id },
          ip,
        },
        tx,
      );
    });
  }

  /** Removes one of the request's files. `remove` runs last (the file row, then the bytes); 404 when the file is not
      on this request. `check` sees the item the file is on. */
  removeFile(
    requestId: string,
    fileId: string,
    check: (r: LockedDocRequest, itemKey: string) => void,
    remove: (tx: Tx, file: StoredFile) => Promise<void>,
    itemStatus: (fileCount: number) => 'PENDING' | 'RECEIVED',
    actor: AuditActor,
    ip?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, requestId);
      const doc = await tx.docFile.findFirst({ where: { requestId, fileId }, select: { itemKey: true, file: true } });
      if (!doc) throw notFound('document_file');
      check(r, doc.itemKey);
      const item = r.items.find((i) => i.key === doc.itemKey)!;
      await tx.docItem.update({
        where: { requestId_key: { requestId, key: doc.itemKey } },
        data: { status: itemStatus(item._count.files - 1) },
      });
      await tx.docRequest.update({ where: { id: requestId }, data: { updatedAt: new Date() } });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'doc_request.file_removed',
          entityId: requestId,
          before: { itemKey: doc.itemKey, fileId },
          ip,
        },
        tx,
      );
      await remove(tx, doc.file);
    });
  }

  /** BR-HIR-024 / 026: the candidate submits or declines — the new status and its fields, audited with the IP. */
  answer(
    requestId: string,
    check: (r: LockedDocRequest) => void,
    status: Extract<DocRequestStatus, 'SUBMITTED' | 'DECLINED'>,
    data: Prisma.DocRequestUncheckedUpdateInput,
    audit: Prisma.InputJsonObject,
    actor: AuditActor,
    ip?: string,
  ) {
    return this.locked(requestId, check, async (tx, r) => {
      await tx.docRequest.update({ where: { id: requestId }, data: { ...data, status } });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: status === 'SUBMITTED' ? 'doc_request.submitted' : 'doc_request.declined',
          entityId: requestId,
          before: { status: r.status },
          after: { status, ...audit },
          ip,
        },
        tx,
      );
    });
  }

  /* ---------------------------------------------------------------- helpers */

  /** Runs `work` with the request row locked, after `check` passed on its state under the lock. */
  private locked(
    requestId: string,
    check: (r: LockedDocRequest) => void,
    work: (tx: Tx, r: LockedDocRequest) => Promise<void>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, requestId);
      check(r);
      await work(tx, r);
    });
  }

  private async lock(tx: Tx, requestId: string): Promise<LockedDocRequest> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM doc_requests WHERE id = ${requestId}::uuid FOR UPDATE`;
    if (!rows.length) throw notFound('doc_request');
    return tx.docRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: {
        id: true,
        status: true,
        willingAt: true,
        refName: true,
        refDesignation: true,
        refPhone: true,
        items: {
          select: { key: true, label: true, required: true, status: true, _count: { select: { files: true } } },
          orderBy: { position: 'asc' },
        },
      },
    });
  }

  private async insert(
    tx: Tx,
    applicationId: string,
    dueDate: Date,
    checklist: readonly DocSlot[],
    actor: AuditActor,
    tokenHash: string | null,
  ): Promise<string> {
    const now = new Date();
    const { id } = await tx.docRequest
      .create({
        data: {
          applicationId,
          dueDate,
          sentAt: now,
          sentById: actor.id!,
          linkTokenHash: tokenHash,
          linkIssuedAt: tokenHash ? now : null,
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

  private async guardedUpdate(tx: Tx, before: DocRequestRecord, data: Prisma.DocRequestUncheckedUpdateManyInput) {
    const { count } = await tx.docRequest.updateMany({ where: { id: before.id, updatedAt: before.updatedAt }, data });
    if (count === 0) {
      throw conflict('doc_request.changed', 'This request was changed by someone else. Reload it and try again.');
    }
  }
}
