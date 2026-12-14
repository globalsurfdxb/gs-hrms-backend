import { Injectable } from '@nestjs/common';
import type { FilePurpose, Prisma, StoredFile } from '../../../generated/prisma/client.js';
import { AuditService, SYSTEM_ACTOR, type AuditActor } from '../../audit/audit.service.js';
import { PrismaService } from '../../database/prisma.service.js';

/** Frontend audit module of each kind of file. */
const AUDIT_MODULE: Record<FilePurpose, string> = {
  EMPLOYEE_FILE: 'Employee',
  ONBOARDING_DOCUMENT: 'Onboarding',
  PREOFFER_DOCUMENT: 'Hiring',
  CANDIDATE_CV: 'Hiring',
  CAREERS_CV: 'Hiring',
};

export interface FileAuditContext {
  actor: AuditActor;
  ip?: string;
}

export type NewStoredFile = Prisma.StoredFileUncheckedCreateInput & { id: string; purpose: FilePurpose };

type Tx = Prisma.TransactionClient;

/* Audit rows hold ids, sizes and types — never file names or contents. The `…In(tx)` methods write inside a
   transaction the caller (a module's repository) opened, so the file row, its audit row and the module's own change
   commit together. */
@Injectable()
export class FilesRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  employeePlacement(id: string) {
    return this.prisma.employee.findUnique({ where: { id }, select: { id: true, reportingManagerId: true } });
  }

  /** `/api/files` serves employee files only; a module's files go through that module's routes. */
  listEmployeeFiles(ownerEmployeeId: string) {
    return this.prisma.storedFile.findMany({
      where: { ownerEmployeeId, purpose: 'EMPLOYEE_FILE' },
      orderBy: { createdAt: 'desc' },
    });
  }

  findEmployeeFile(id: string) {
    return this.prisma.storedFile.findFirst({ where: { id, purpose: 'EMPLOYEE_FILE' } });
  }

  create(data: NewStoredFile, ctx: FileAuditContext) {
    return this.prisma.$transaction((tx) => this.createIn(tx, data, ctx));
  }

  async createIn(tx: Tx, data: NewStoredFile, ctx: FileAuditContext): Promise<StoredFile> {
    const file = await tx.storedFile.create({ data });
    await this.audit.record(
      {
        actor: ctx.actor,
        module: AUDIT_MODULE[file.purpose],
        action: 'file.uploaded',
        entityType: 'file',
        entityId: file.id,
        after: {
          purpose: file.purpose,
          ownerEmployeeId: file.ownerEmployeeId,
          sizeBytes: file.sizeBytes,
          contentType: file.contentType,
          ...(file.scanStatus === 'PENDING' ? { scanStatus: file.scanStatus } : {}),
        },
        ip: ctx.ip,
      },
      tx,
    );
    return file;
  }

  remove(file: StoredFile, ctx: FileAuditContext) {
    return this.prisma.$transaction((tx) => this.removeIn(tx, file, ctx));
  }

  async removeIn(tx: Tx, file: StoredFile, ctx: FileAuditContext): Promise<void> {
    await tx.storedFile.delete({ where: { id: file.id } });
    await this.audit.record(
      {
        actor: ctx.actor,
        module: AUDIT_MODULE[file.purpose],
        action: 'file.deleted',
        entityType: 'file',
        entityId: file.id,
        before: { purpose: file.purpose, ownerEmployeeId: file.ownerEmployeeId },
        ip: ctx.ip,
      },
      tx,
    );
  }

  /** A module's files that belong to no employee yet now belong to this one (an onboarding case's submit). */
  async assignOwnerIn(tx: Tx, fileIds: string[], ownerEmployeeId: string, ctx: FileAuditContext): Promise<number> {
    const files = await tx.storedFile.findMany({
      where: { id: { in: fileIds }, purpose: { not: 'EMPLOYEE_FILE' }, ownerEmployeeId: null },
      select: { id: true, purpose: true },
    });
    if (!files.length) return 0;
    await tx.storedFile.updateMany({ where: { id: { in: files.map((f) => f.id) } }, data: { ownerEmployeeId } });
    for (const file of files) {
      await this.audit.record(
        {
          actor: ctx.actor,
          module: AUDIT_MODULE[file.purpose],
          action: 'file.owner_assigned',
          entityType: 'file',
          entityId: file.id,
          before: { ownerEmployeeId: null },
          after: { purpose: file.purpose, ownerEmployeeId },
          ip: ctx.ip,
        },
        tx,
      );
    }
    return files.length;
  }

  findForScan(id: string) {
    return this.prisma.storedFile.findUnique({ where: { id } });
  }

  /** Files still waiting for a scan that were saved before `before` (the sweep), oldest first. */
  async pendingScan(before: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.storedFile.findMany({
      where: { scanStatus: 'PENDING', createdAt: { lt: before } },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** Records ClamAV's answer on a PENDING file with its audit row (as the system); for an infected file
      `deleteBytes` runs last in the same transaction, so the bytes and the status go together. False when the file is
      gone or no longer PENDING (scanned already). */
  markScanned(
    file: StoredFile,
    verdict: { clean: true } | { clean: false; signature: string },
    deleteBytes: () => Promise<void>,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.storedFile.updateMany({
        where: { id: file.id, scanStatus: 'PENDING' },
        data: { scanStatus: verdict.clean ? 'CLEAN' : 'INFECTED', scannedAt: new Date() },
      });
      if (!count) return false;
      await this.audit.record(
        {
          actor: SYSTEM_ACTOR,
          module: AUDIT_MODULE[file.purpose],
          action: verdict.clean ? 'file.scan_clean' : 'file.infected',
          entityType: 'file',
          entityId: file.id,
          before: { scanStatus: 'PENDING' },
          after: verdict.clean
            ? { purpose: file.purpose, scanStatus: 'CLEAN' }
            : { purpose: file.purpose, scanStatus: 'INFECTED', signature: verdict.signature },
        },
        tx,
      );
      if (!verdict.clean) await deleteBytes();
      return true;
    });
  }

  recordDownload(file: StoredFile, ctx: FileAuditContext) {
    return this.audit.record({
      actor: ctx.actor,
      module: AUDIT_MODULE[file.purpose],
      action: 'file.downloaded',
      entityType: 'file',
      entityId: file.id,
      after: { purpose: file.purpose, ownerEmployeeId: file.ownerEmployeeId },
      ip: ctx.ip,
    });
  }
}
