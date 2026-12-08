import { Injectable } from '@nestjs/common';
import type { FilePurpose, Prisma, StoredFile } from '../../../generated/prisma/client.js';
import { AuditService, type AuditActor } from '../../audit/audit.service.js';
import { PrismaService } from '../../database/prisma.service.js';

/** Frontend audit module of each kind of file. */
const AUDIT_MODULE: Record<FilePurpose, string> = { EMPLOYEE_FILE: 'Employee', ONBOARDING_DOCUMENT: 'Onboarding' };

export interface FileAuditContext {
  actor: AuditActor;
  ip?: string;
}

/* Audit rows hold ids, sizes and types — never file names or contents. */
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

  create(data: Prisma.StoredFileUncheckedCreateInput & { id: string; purpose: FilePurpose }, ctx: FileAuditContext) {
    return this.prisma.$transaction(async (tx) => {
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
          },
          ip: ctx.ip,
        },
        tx,
      );
      return file;
    });
  }

  remove(file: StoredFile, ctx: FileAuditContext) {
    return this.prisma.$transaction(async (tx) => {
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
