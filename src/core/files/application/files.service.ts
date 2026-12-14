import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { StoredFile } from '../../../generated/prisma/client.js';
import type { AuthUser } from '../../auth/auth-user.js';
import { actorOf } from '../../audit/audit.service.js';
import { employeeScopeOf, inEmployeeScope } from '../../iam/data-scope.js';
import { notFound } from '../../../shared/errors/app-error.js';
import { FILE_STORES, type FileStores } from '../infrastructure/file-storage.js';
import { FilesRepository } from '../infrastructure/files.repository.js';
import { assertServable, checkUpload, type MultipartUpload } from './file-rules.js';

/* Private files (docs/files.md). Bytes go to the configured store under a generated key; the database holds the
   metadata and who may reach it. `/api/files` serves employee files only — a module's files go through that
   module's routes. */
@Injectable()
export class FilesService {
  constructor(
    private readonly files: FilesRepository,
    @Inject(FILE_STORES) private readonly stores: FileStores,
  ) {}

  async list(user: AuthUser, ownerEmployeeId?: string): Promise<StoredFile[]> {
    const owner = ownerEmployeeId ?? user.employeeId;
    await this.assertEmployeeInScope(owner, user, 'view');
    return this.files.listEmployeeFiles(owner);
  }

  async upload(
    upload: MultipartUpload | undefined,
    ownerEmployeeId: string | undefined,
    user: AuthUser,
    ip?: string,
  ): Promise<StoredFile> {
    const file = checkUpload(upload);
    const owner = ownerEmployeeId ?? user.employeeId;
    await this.assertEmployeeInScope(owner, user, 'edit');

    const store = this.stores.current();
    const id = randomUUID();
    await store.put(id, file.bytes, file.contentType);
    try {
      return await this.files.create(
        {
          id,
          provider: store.name,
          storageKey: id,
          purpose: 'EMPLOYEE_FILE',
          ownerEmployeeId: owner,
          uploadedById: user.employeeId,
          originalName: file.originalName,
          contentType: file.contentType,
          sizeBytes: file.bytes.byteLength,
        },
        { actor: actorOf(user), ip },
      );
    } catch (error) {
      await store.delete(id).catch(() => undefined);
      throw error;
    }
  }

  async download(id: string, user: AuthUser, ip?: string): Promise<{ file: StoredFile; bytes: Buffer }> {
    const file = await this.employeeFile(id, user, 'view');
    assertServable(file);
    const bytes = await this.stores.of(file.provider).get(file.storageKey);
    await this.files.recordDownload(file, { actor: actorOf(user), ip });
    return { file, bytes };
  }

  /** Removes the bytes first: if that fails nothing changes, and deleting again is safe. */
  async delete(id: string, user: AuthUser, ip?: string): Promise<void> {
    const file = await this.employeeFile(id, user, 'edit');
    await this.stores.of(file.provider).delete(file.storageKey);
    await this.files.remove(file, { actor: actorOf(user), ip });
  }

  private async employeeFile(id: string, user: AuthUser, action: 'view' | 'edit'): Promise<StoredFile> {
    const file = await this.files.findEmployeeFile(id);
    if (!file?.ownerEmployeeId) throw notFound('file');
    await this.assertEmployeeInScope(file.ownerEmployeeId, user, action);
    return file;
  }

  private async assertEmployeeInScope(employeeId: string, user: AuthUser, action: 'view' | 'edit'): Promise<void> {
    const target = await this.files.employeePlacement(employeeId);
    const scope = employeeScopeOf(user, action);
    if (!target || !inEmployeeScope(scope, target)) throw notFound('file');
  }
}
