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
      verifiedBy: PERSON,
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

/** A request's state as read under its row lock (a candidate's change or HR's review). */
const LOCKED = {
  id: true,
  status: true,
  willingAt: true,
  refName: true,
  refDesignation: true,
  refPhone: true,
  refStatus: true,
  items: {
    select: { key: true, label: true, required: true, status: true, _count: { select: { files: true } } },
    orderBy: { position: 'asc' },
  },
} as const satisfies Prisma.DocRequestSelect;

export type LockedDocRequest = Prisma.DocRequestGetPayload<{ select: typeof LOCKED }>;

export interface DraftChange {
  willingAt?: Date | null;
  refName?: string | null;
  refDesignation?: string | null;
  refPhone?: string | null;
  /** A sent-back referral is open for review again once the candidate changes it. */
  refStatus?: 'PENDING';
}

/** HR's decision on an item or the referral (step 5a-ii PR 2). */
export interface ReviewDecision {
  status: 'VERIFIED' | 'REJECTED';
  note: string | null;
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

  /** The candidate's answers (willing, referral), worked out from the state under the lock. Audited by field name
      only — never the values. */
  saveDraft(requestId: string, change: (r: LockedDocRequest) => DraftChange, actor: AuditActor, ip?: string) {
    let data: DraftChange = {};
    return this.locked(
      requestId,
      (r) => (data = change(r)),
      async (tx) => {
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
      },
    );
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

  /* ------------------------------------------------------------- HR's review (step 5a-ii PR 2, D1) */

  /** BR-HIR-024: HR verifies or sends back one item (may change it until the review is completed). */
  decideItem(
    requestId: string,
    key: string,
    check: (r: LockedDocRequest) => void,
    decision: ReviewDecision,
    actor: AuditActor,
  ) {
    return this.reviewChange(requestId, check, actor, async (tx) => {
      await tx.docItem.update({
        where: { requestId_key: { requestId, key } },
        data: {
          status: decision.status,
          note: decision.note,
          verifiedById: decision.status === 'VERIFIED' ? actor.id : null,
          verifiedAt: decision.status === 'VERIFIED' ? new Date() : null,
        },
      });
      return {
        action: decision.status === 'VERIFIED' ? 'doc_request.item_verified' : 'doc_request.item_sent_back',
        after: { key, status: decision.status, note: decision.note },
      };
    });
  }

  /** BR-HIR-024: HR verifies or rejects the background-verification referral. */
  decideReferral(requestId: string, check: (r: LockedDocRequest) => void, decision: ReviewDecision, actor: AuditActor) {
    return this.reviewChange(requestId, check, actor, async (tx) => {
      await tx.docRequest.update({
        where: { id: requestId },
        data: {
          refStatus: decision.status,
          refNote: decision.note,
          refVerifiedById: decision.status === 'VERIFIED' ? actor.id : null,
          refVerifiedAt: decision.status === 'VERIFIED' ? new Date() : null,
        },
      });
      return {
        action: decision.status === 'VERIFIED' ? 'doc_request.referral_verified' : 'doc_request.referral_sent_back',
        after: { status: decision.status, note: decision.note },
      };
    });
  }

  /** D1: the review's outcome (from the state under the lock) — VERIFIED (who and when) or NEEDS_CHANGES. */
  /** D1. NEEDS_CHANGES also issues a new link (`fixLinkHash`; step 5a-ii PR 3): only the hash of a link is kept, so
      the "send again" email can only carry a link made now. The earlier link stops working. */
  completeReview(
    requestId: string,
    outcome: (r: LockedDocRequest) => 'VERIFIED' | 'NEEDS_CHANGES',
    fixLinkHash: string,
    actor: AuditActor,
  ) {
    return this.reviewChange(
      requestId,
      () => undefined,
      actor,
      async (tx, r) => {
        const status = outcome(r);
        await tx.docRequest.update({
          where: { id: requestId },
          data:
            status === 'VERIFIED'
              ? { status, verifiedById: actor.id, verifiedAt: new Date() }
              : {
                  status,
                  verifiedById: null,
                  verifiedAt: null,
                  linkTokenHash: fixLinkHash,
                  linkIssuedAt: new Date(),
                },
        });
        return {
          action: 'doc_request.review_completed',
          before: { status: r.status },
          after: status === 'VERIFIED' ? { status } : { status, link: 'issued' },
        };
      },
    );
  }

  /** A file attached to this request (404 when it is not one of the request's files). */
  async fileOf(requestId: string, fileId: string): Promise<StoredFile> {
    const doc = await this.prisma.docFile.findFirst({ where: { requestId, fileId }, select: { file: true } });
    if (!doc) throw notFound('document_file');
    return doc.file;
  }

  /* ------------------------------------------------------------- D5 notice and Q20 retention (step 5a-ii PR 3) */

  /** What the recruiter's note needs (D5): who, which job, and the recruiter (else the TA Manager). */
  noticeFacts(requestId: string) {
    return this.prisma.docRequest.findUnique({
      where: { id: requestId },
      select: {
        declineReason: true,
        application: {
          select: {
            candidate: { select: { id: true, name: true } },
            job: {
              select: {
                code: true,
                requisition: { select: { title: true } },
                recruiter: { select: { fullName: true, email: true } },
                taManager: { select: { fullName: true, email: true } },
              },
            },
          },
        },
      },
    });
  }

  /** Q20 / D9: requests whose application ended (rejected or withdrawn, not hired) before the cutoff and still hold
      files. "Ended" is the latest stage change into the exit: none at or after the cutoff, one before it. */
  async purgeDue(cutoff: Date, take: number): Promise<string[]> {
    const rows = await this.prisma.docRequest.findMany({
      where: purgeDueWhere(cutoff),
      select: { id: true },
      orderBy: { id: 'asc' },
      take,
    });
    return rows.map((r) => r.id);
  }

  /** Q20: deletes one request's files (rows and bytes, through `remove`, in this transaction), sets
      `files_purged_at` and audits `doc_request.files_purged`. The request, its items and statuses stay. Re-checked
      under the row lock — an application reopened since the read keeps its files. Returns the number of files. */
  purgeFiles(
    requestId: string,
    cutoff: Date,
    remove: (tx: Tx, file: StoredFile) => Promise<void>,
    actor: AuditActor,
  ): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        await this.lock(tx, requestId);
        const due = await tx.docRequest.count({ where: { id: requestId, ...purgeDueWhere(cutoff) } });
        if (!due) return 0;
        // A file given to an employee (onboarding reuse, step 5a-ii PR 4) is theirs now: never deleted here.
        const docs = await tx.docFile.findMany({
          where: { requestId, file: { ownerEmployeeId: null } },
          select: { file: true },
        });
        for (const d of docs) await remove(tx, d.file);
        await tx.docRequest.update({ where: { id: requestId }, data: { filesPurgedAt: new Date() } });
        await this.audit.record(
          {
            ...AUDIT,
            actor,
            action: 'doc_request.files_purged',
            entityId: requestId,
            after: { files: docs.length, endedBefore: cutoff.toISOString().slice(0, 10) },
          },
          tx,
        );
        return docs.length;
      },
      // Each file's bytes are deleted from storage inside the transaction (core/files `remove`).
      { timeout: 120_000 },
    );
  }

  /* ---------------------------------------------------------------- helpers */

  /** An HR review change: under the row lock, `check` first, then the change and its audit row; returns the request. */
  private reviewChange(
    requestId: string,
    check: (r: LockedDocRequest) => void,
    actor: AuditActor,
    work: (
      tx: Tx,
      r: LockedDocRequest,
    ) => Promise<{ action: string; before?: Prisma.InputJsonObject; after: Prisma.InputJsonObject }>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, requestId);
      check(r);
      const audit = await work(tx, r);
      await tx.docRequest.update({ where: { id: requestId }, data: { updatedAt: new Date() } });
      await this.audit.record({ ...AUDIT, actor, entityId: requestId, ...audit }, tx);
      return tx.docRequest.findUniqueOrThrow({ where: { id: requestId }, select: DOC_REQUEST });
    });
  }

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
    return tx.docRequest.findUniqueOrThrow({ where: { id: requestId }, select: LOCKED });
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

/** Q20 / D9: the application ended (REJECTED / WITHDRAWN — ON_HOLD is not an end) before the cutoff, was not hired,
    and the request still holds files that were not purged. */
const ENDED = ['REJECTED', 'WITHDRAWN'] as const;
function purgeDueWhere(cutoff: Date): Prisma.DocRequestWhereInput {
  return {
    filesPurgedAt: null,
    items: { some: { files: { some: { file: { ownerEmployeeId: null } } } } },
    application: {
      exit: { in: [...ENDED] },
      stage: { not: 'HIRED' },
      history: {
        some: { to: { in: [...ENDED] }, at: { lt: cutoff } },
        none: { to: { in: [...ENDED] }, at: { gte: cutoff } },
      },
    },
  };
}
