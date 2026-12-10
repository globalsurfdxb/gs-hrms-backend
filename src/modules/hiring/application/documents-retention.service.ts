import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { SYSTEM_ACTOR } from '../../../core/audit/audit.service.js';
import { ModuleFilesService } from '../../../core/files/application/module-files.service.js';
import { JobsService } from '../../../core/jobs/jobs.service.js';
import { filesPurgeCutoff } from '../domain/document-retention.js';
import { DocumentsRepository } from '../infrastructure/documents.repository.js';

/* Q20 / D9 (step 5a-ii PR 3): the daily job `hiring.preoffer-files.purge` (03:40 Dubai) deletes the pre-offer document
   files of applications that ended (rejected / withdrawn, not hired) more than 90 days ago — rows and bytes through
   core/files, then `files_purged_at` and the audit row `doc_request.files_purged`, one request per transaction, as
   the system. Requests, items and statuses stay. Batches of 50 until none are left (bounded per run). */

export const PURGE_QUEUE = 'hiring.preoffer-files.purge';
const BATCH = 50;
/** A run stops after this many batches; the next day goes on. */
const MAX_BATCHES = 20;

@Injectable()
export class DocumentsRetentionService implements OnModuleInit {
  private readonly log = new Logger(DocumentsRetentionService.name);

  constructor(
    private readonly documents: DocumentsRepository,
    private readonly files: ModuleFilesService,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register(PURGE_QUEUE, () => this.purge().then(() => undefined), { retryLimit: 2 });
    this.jobs.scheduleDaily(PURGE_QUEUE, '40 3 * * *');
  }

  /** Returns how many requests had their files deleted. One failing request is logged and skipped. */
  async purge(now = new Date()): Promise<number> {
    const cutoff = filesPurgeCutoff(now);
    const failed = new Set<string>();
    let purged = 0;
    for (let n = 0; n < MAX_BATCHES; n++) {
      const ids = (await this.documents.purgeDue(cutoff, BATCH + failed.size)).filter((id) => !failed.has(id));
      if (!ids.length) break;
      for (const id of ids) {
        try {
          const count = await this.documents.purgeFiles(
            id,
            cutoff,
            (tx, file) => this.files.remove(tx, file, { actor: SYSTEM_ACTOR }),
            SYSTEM_ACTOR,
          );
          if (count) purged++;
          else failed.add(id); // no longer due (reopened): not picked again this run
        } catch (err) {
          failed.add(id);
          this.log.error({ requestId: id, error: (err as Error)?.name ?? 'Error' }, 'Pre-offer files not purged');
        }
      }
    }
    if (purged)
      this.log.log({ requests: purged }, 'Pre-offer document files deleted (90 days after the application ended)');
    return purged;
  }
}
