import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { SYSTEM_ACTOR } from '../../../core/audit/audit.service.js';
import { ModuleFilesService } from '../../../core/files/application/module-files.service.js';
import { JobsService } from '../../../core/jobs/jobs.service.js';
import { careersRetentionCutoffs } from '../domain/careers-retention.js';
import { InboundApplicationsRepository } from '../infrastructure/inbound-applications.repository.js';

/* Job distribution B2c (D9, BR-HIR-071): the daily job `hiring.careers-applications.retention` (03:55) deletes careers
   page applications that are no longer needed, with their CVs — one application per transaction, as the system.
   Rules in domain/careers-retention.ts, the deleting in InboundApplicationsRepository.deleteDue. */

export const CAREERS_RETENTION_QUEUE = 'hiring.careers-applications.retention';
const BATCH = 50;
/** A run stops after this many batches; the next day goes on. */
const MAX_BATCHES = 20;

@Injectable()
export class CareersRetentionService implements OnModuleInit {
  private readonly log = new Logger(CareersRetentionService.name);

  constructor(
    private readonly inbound: InboundApplicationsRepository,
    private readonly files: ModuleFilesService,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register(CAREERS_RETENTION_QUEUE, () => this.run().then(() => undefined), { retryLimit: 2 });
    this.jobs.scheduleDaily(CAREERS_RETENTION_QUEUE, '55 3 * * *');
  }

  /** Returns how many applications were deleted. One failing application is logged and skipped. */
  async run(now = new Date()): Promise<number> {
    const cutoffs = careersRetentionCutoffs(now);
    const skipped = new Set<string>();
    let deleted = 0;
    for (let n = 0; n < MAX_BATCHES; n++) {
      const ids = (await this.inbound.due(cutoffs, BATCH + skipped.size)).filter((id) => !skipped.has(id));
      if (!ids.length) break;
      for (const id of ids) {
        try {
          const reason = await this.inbound.deleteDue(
            id,
            cutoffs,
            (tx, file) => this.files.remove(tx, file, { actor: SYSTEM_ACTOR }),
            SYSTEM_ACTOR,
          );
          if (reason) deleted++;
          else skipped.add(id); // no longer due (changed since the read)
        } catch (err) {
          skipped.add(id);
          this.log.error({ inboundId: id, error: (err as Error)?.name ?? 'Error' }, 'Careers application not deleted');
        }
      }
    }
    if (deleted) this.log.log({ applications: deleted }, 'Careers page applications deleted (BR-HIR-071)');
    return deleted;
  }
}
