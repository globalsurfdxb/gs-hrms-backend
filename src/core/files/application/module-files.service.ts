import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { FilePurpose, Prisma, StoredFile } from '../../../generated/prisma/client.js';
import { FILE_STORES, type FileStores, type StorageProviderName } from '../infrastructure/file-storage.js';
import { FilesRepository, type FileAuditContext } from '../infrastructure/files.repository.js';
import { assertServable, type CheckedUpload } from './file-rules.js';
import { FileScanService } from './file-scan.service.js';

export {
  assertServable,
  checkUpload,
  MAX_FILE_BYTES,
  type CheckedUpload,
  type MultipartUpload,
  type UploadExtension,
} from './file-rules.js';
export type { FileAuditContext } from '../infrastructure/files.repository.js';

export type ModuleFilePurpose = Exclude<FilePurpose, 'EMPLOYEE_FILE'>;

/** Bytes already in the store, not yet in the database. */
export interface PendingFile {
  readonly id: string;
  readonly provider: StorageProviderName;
  readonly originalName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

type Tx = Prisma.TransactionClient;

/* Files a module owns (an onboarding case's documents, docs/files.md): the module decides who may reach them and
   serves them from its own routes — never `/api/files`. This service keeps the bytes, the stored_files row and its
   audit row together:
   - upload: `checkUpload` → `put` (bytes in the store) → `record` inside the module's transaction → `abandon` if that
     transaction fails;
   - delete: `remove` as the last step of the module's transaction — the row and its audit row, then the bytes; if the
     bytes cannot be deleted the transaction rolls back and nothing changes (deleting again is safe);
   - read: `read` (bytes, then a download audit row) — refused while a malware scan is pending or found malware;
   - scan: `record` with `scan: true` saves the file PENDING; call `requestScan` after the transaction commits. */
@Injectable()
export class ModuleFilesService {
  private readonly log = new Logger(ModuleFilesService.name);

  constructor(
    private readonly files: FilesRepository,
    @Inject(FILE_STORES) private readonly stores: FileStores,
    private readonly scans: FileScanService,
  ) {}

  /** Writes checked bytes to the current store under a new id (503 file.storage_disabled when none is set up). */
  async put(file: CheckedUpload): Promise<PendingFile> {
    const store = this.stores.current();
    const id = randomUUID();
    await store.put(id, file.bytes, file.contentType);
    return {
      id,
      provider: store.name,
      originalName: file.originalName,
      contentType: file.contentType,
      sizeBytes: file.bytes.byteLength,
    };
  }

  /** The file's row and its audit row, in the caller's transaction. */
  record(
    tx: Tx,
    file: PendingFile,
    /** uploadedById is null only for a candidate's PREOFFER_DOCUMENT (uploaded on their link; CHECK in the database).
        `scan`: a file taken from anyone — saved PENDING, served once ClamAV passes it (call `requestScan`). */
    meta: {
      purpose: ModuleFilePurpose;
      ownerEmployeeId: string | null;
      uploadedById: string | null;
      scan?: boolean;
    },
    ctx: FileAuditContext,
  ): Promise<StoredFile> {
    return this.files.createIn(
      tx,
      {
        id: file.id,
        provider: file.provider,
        storageKey: file.id,
        purpose: meta.purpose,
        ownerEmployeeId: meta.ownerEmployeeId,
        uploadedById: meta.uploadedById,
        originalName: file.originalName,
        contentType: file.contentType,
        sizeBytes: file.sizeBytes,
        ...(meta.scan ? { scanStatus: 'PENDING' as const } : {}),
      },
      ctx,
    );
  }

  /** The bytes of a `put` whose transaction failed. A failure leaves an unreferenced object (logged by id only). */
  async abandon(file: PendingFile): Promise<void> {
    await this.stores
      .of(file.provider)
      .delete(file.id)
      .catch((err: unknown) =>
        this.log.warn({ err, fileId: file.id }, 'Could not delete the bytes of a failed upload'),
      );
  }

  /** True when files taken from the public can be scanned (a scanner is configured); a public upload stays closed
      otherwise, so nothing waits for a scan that never comes. */
  get scanAvailable(): boolean {
    return this.scans.available;
  }

  /** Queues the malware scan of a file recorded with `scan: true`. Call after the transaction committed. */
  requestScan(fileId: string): Promise<void> {
    return this.scans.request(fileId);
  }

  /** 409 file.scan_pending while the scan has not passed the file; 409 file.infected once it found malware. */
  async read(file: StoredFile, ctx: FileAuditContext): Promise<Buffer> {
    assertServable(file);
    const bytes = await this.stores.of(file.provider).get(file.storageKey);
    await this.files.recordDownload(file, ctx);
    return bytes;
  }

  /** Call last in the caller's transaction: the row and its audit row, then the bytes. */
  async remove(tx: Tx, file: StoredFile, ctx: FileAuditContext): Promise<void> {
    if (file.purpose === 'EMPLOYEE_FILE') throw new Error('Employee files are removed through FilesService');
    await this.files.removeIn(tx, file, ctx);
    await this.stores.of(file.provider).delete(file.storageKey);
  }

  /** Module files that belong to no employee yet now belong to this one (in the caller's transaction, audited). */
  assignOwner(tx: Tx, fileIds: string[], ownerEmployeeId: string, ctx: FileAuditContext): Promise<number> {
    return fileIds.length ? this.files.assignOwnerIn(tx, fileIds, ownerEmployeeId, ctx) : Promise.resolve(0);
  }
}
