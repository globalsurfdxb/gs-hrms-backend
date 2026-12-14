import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { JobsService } from '../../jobs/jobs.service.js';
import { FILE_STORES, type FileStores } from '../infrastructure/file-storage.js';
import { FilesRepository } from '../infrastructure/files.repository.js';
import type { MalwareScanner } from '../infrastructure/clamav.scanner.js';

export const FILE_SCANNER = Symbol('FILE_SCANNER');

/** One file: `{ fileId }`, keyed by the id so a file is queued once at a time. */
export const SCAN_QUEUE = 'files.scan';
/** Every 10 minutes: files still PENDING after a while are queued again (a lost or failed job). */
export const SCAN_SWEEP_QUEUE = 'files.scan-sweep';
const SWEEP_AFTER_MS = 5 * 60_000;
const SWEEP_BATCH = 100;

/* Malware scan (job distribution B0, D6, docs/files.md): files a module saves with `scan: true` are PENDING until
   ClamAV answers. The job reads the bytes from the store, sends them to clamd and records the answer with an audit
   row; an infected file's bytes are deleted in the same transaction and the row stays INFECTED, so the module can see
   it. Idempotent: a file that is no longer PENDING is left alone. Without a scanner (CLAMAV_URL not set) files stay
   PENDING — never served — and nothing is marked clean. Logs carry file ids only. */
@Injectable()
export class FileScanService implements OnModuleInit {
  private readonly log = new Logger(FileScanService.name);
  private warned = false;

  constructor(
    private readonly files: FilesRepository,
    private readonly jobs: JobsService,
    @Inject(FILE_STORES) private readonly stores: FileStores,
    @Inject(FILE_SCANNER) private readonly scanner: MalwareScanner | null,
  ) {}

  onModuleInit(): void {
    this.jobs.register<{ fileId: string }>(SCAN_QUEUE, ({ fileId }) => this.scan(fileId).then(() => undefined), {
      retryLimit: 5,
      retryDelaySeconds: 60,
    });
    this.jobs.register(SCAN_SWEEP_QUEUE, () => this.sweep().then(() => undefined), { retryLimit: 0 });
    this.jobs.scheduleDaily(SCAN_SWEEP_QUEUE, '*/10 * * * *');
  }

  /** True when a malware scanner is configured (CLAMAV_URL). */
  get available(): boolean {
    return !!this.scanner;
  }

  /** Queues the scan of a file saved PENDING. Call after the transaction that recorded the file has committed. */
  request(fileId: string): Promise<void> {
    return this.jobs.send(SCAN_QUEUE, { fileId }, { key: fileId });
  }

  /** Scans one PENDING file. Returns the new status, or null when nothing was done. Throws when ClamAV gave no
      answer, so the job is retried. */
  async scan(fileId: string): Promise<'CLEAN' | 'INFECTED' | null> {
    if (!this.scanner) {
      this.warnNoScanner();
      return null;
    }
    const file = await this.files.findForScan(fileId);
    if (!file || file.scanStatus !== 'PENDING') return null;
    const store = this.stores.of(file.provider);
    const verdict = await this.scanner.scan(await store.get(file.storageKey));
    const changed = await this.files.markScanned(file, verdict, () => store.delete(file.storageKey));
    if (!changed) return null;
    if (!verdict.clean) this.log.warn({ fileId, purpose: file.purpose }, 'Malware found: the file was deleted');
    return verdict.clean ? 'CLEAN' : 'INFECTED';
  }

  /** Queues files left PENDING for more than five minutes. Returns how many were queued. */
  async sweep(now = new Date()): Promise<number> {
    if (!this.scanner) {
      this.warnNoScanner();
      return 0;
    }
    const ids = await this.files.pendingScan(new Date(now.getTime() - SWEEP_AFTER_MS), SWEEP_BATCH);
    for (const id of ids) await this.request(id);
    return ids.length;
  }

  private warnNoScanner(): void {
    if (this.warned) return;
    this.warned = true;
    this.log.warn('CLAMAV_URL is not set: files waiting for a malware scan stay pending and are not served');
  }
}
