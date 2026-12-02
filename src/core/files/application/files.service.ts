import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../../auth/auth-user.js';
import { AuditService, actorOf } from '../../audit/audit.service.js';
import { employeeScopeOf, inEmployeeScope } from '../../iam/data-scope.js';
import { AppError, notFound } from '../../../shared/errors/app-error.js';
import { FILE_STORAGE, type FileStorageProvider } from '../infrastructure/file-storage.js';
import { FilesRepository } from '../infrastructure/files.repository.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

const TYPES: Record<string, { mime: string; signature: (bytes: Buffer) => boolean }> = {
  '.pdf': { mime: 'application/pdf', signature: (b) => b.subarray(0, 5).toString() === '%PDF-' },
  '.png': {
    mime: 'image/png',
    signature: (b) => b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  },
  '.jpg': { mime: 'image/jpeg', signature: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.jpeg': { mime: 'image/jpeg', signature: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.doc': {
    mime: 'application/msword',
    signature: (b) => b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
  },
  '.docx': {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    signature: (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && [0x03, 0x05, 0x07].includes(b[2]),
  },
};

export interface MultipartUpload {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

@Injectable()
export class FilesService {
  constructor(
    private readonly files: FilesRepository,
    private readonly audit: AuditService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorageProvider,
  ) {}

  async list(user: AuthUser, ownerEmployeeId?: string) {
    const owner = ownerEmployeeId ?? user.employeeId;
    await this.assertEmployeeInScope(owner, user, 'view');
    return (await this.files.list(owner)).map((f) => ({
      id: f.id,
      ownerEmployeeId: f.ownerEmployeeId,
      fileName: f.originalName,
      contentType: f.contentType,
      sizeBytes: f.sizeBytes,
      uploadedAt: f.createdAt,
    }));
  }

  async upload(file: MultipartUpload | undefined, ownerEmployeeId: string | undefined, user: AuthUser, ip?: string) {
    if (!file?.buffer?.length) throw new AppError('file.required', 'Choose a file to upload', 400);
    if (file.size > MAX_FILE_BYTES || file.buffer.byteLength > MAX_FILE_BYTES)
      throw new AppError('file.too_large', 'Files must be 10 MB or smaller', 413);

    const originalName = this.safeFileName(file.originalname);
    const extension = originalName.toLowerCase().slice(originalName.lastIndexOf('.'));
    const type = TYPES[extension];
    if (!type || file.mimetype !== type.mime || !type.signature(file.buffer))
      throw new AppError('file.type_not_allowed', 'Only valid PDF, PNG, JPG, DOC, and DOCX files are allowed', 400);

    const owner = ownerEmployeeId ?? user.employeeId;
    await this.assertEmployeeInScope(owner, user, 'edit');
    const id = randomUUID();
    await this.storage.put(id, file.buffer, type.mime);
    let metadataCreated = false;
    try {
      const stored = await this.files.create({
        id,
        provider: this.storage.name,
        storageKey: id,
        ownerEmployeeId: owner,
        uploadedById: user.employeeId,
        originalName,
        contentType: type.mime,
        sizeBytes: file.buffer.byteLength,
      });
      metadataCreated = true;
      await this.audit.record({
        actor: actorOf(user),
        module: 'Employee',
        action: 'file.uploaded',
        entityType: 'file',
        entityId: stored.id,
        after: { ownerEmployeeId: owner, sizeBytes: stored.sizeBytes, contentType: stored.contentType },
        ip,
      });
      return {
        id: stored.id,
        ownerEmployeeId: stored.ownerEmployeeId,
        fileName: stored.originalName,
        contentType: stored.contentType,
        sizeBytes: stored.sizeBytes,
        uploadedAt: stored.createdAt,
      };
    } catch (error) {
      if (metadataCreated) await this.files.delete(id).catch(() => undefined);
      await this.storage.delete(id).catch(() => undefined);
      throw error;
    }
  }

  async download(id: string, user: AuthUser, ip?: string) {
    const file = await this.files.find(id);
    if (!file) throw notFound('file');
    await this.assertEmployeeInScope(file.ownerEmployeeId, user, 'view');
    const bytes = await this.storage.get(file.storageKey);
    await this.audit.record({
      actor: actorOf(user),
      module: 'Employee',
      action: 'file.downloaded',
      entityType: 'file',
      entityId: file.id,
      after: { ownerEmployeeId: file.ownerEmployeeId },
      ip,
    });
    return { file, bytes };
  }

  async delete(id: string, user: AuthUser, ip?: string): Promise<void> {
    const file = await this.files.find(id);
    if (!file) throw notFound('file');
    await this.assertEmployeeInScope(file.ownerEmployeeId, user, 'edit');
    await this.storage.delete(file.storageKey);
    await this.files.delete(file.id);
    await this.audit.record({
      actor: actorOf(user),
      module: 'Employee',
      action: 'file.deleted',
      entityType: 'file',
      entityId: file.id,
      after: { ownerEmployeeId: file.ownerEmployeeId },
      ip,
    });
  }

  private async assertEmployeeInScope(employeeId: string, user: AuthUser, action: 'view' | 'edit'): Promise<void> {
    const target = await this.files.employeePlacement(employeeId);
    const scope = employeeScopeOf(user, action);
    if (!target || !inEmployeeScope(scope, target)) throw notFound('file');
  }

  private safeFileName(value: string): string {
    const baseName = value.replaceAll('\\', '/').split('/').at(-1);
    const name = baseName
      ?.split('')
      .filter((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && code !== 127;
      })
      .join('')
      .trim();
    if (!name || name.length > 180 || !name.includes('.'))
      throw new AppError('file.invalid_name', 'Invalid file name', 400);
    return name;
  }
}
