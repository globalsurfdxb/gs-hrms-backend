import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { actorOf, SYSTEM_ACTOR } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { ModuleFilesService } from '../../../core/files/application/module-files.service.js';
import { JobsService } from '../../../core/jobs/jobs.service.js';
import { forbidden, notFound } from '../../../shared/errors/app-error.js';
import { assertCanRemove, retentionCutoff } from '../domain/candidate-retention.js';
import { CandidateRetentionRepository, retentionDueWhere } from '../infrastructure/candidate-retention.repository.js';
import { CandidatesRepository } from '../infrastructure/candidates.repository.js';
import { hasFullHiringAccess, hiringScopeOf } from './hiring-access.js';

/* Q10 (decided 2026-12-11): candidates' personal data is removed 12 months after their last activity, by the daily job
   `hiring.candidates.retention` (03:50), one candidate per transaction, as the system — or earlier by HR on request
   (`POST /hiring/candidates/:id/remove-data`). Rules in domain/candidate-retention.ts, the clearing in
   CandidateRetentionRepository. */

export const RETENTION_QUEUE = 'hiring.candidates.retention';
const BATCH = 50;
/** A run stops after this many batches; the next day goes on. */
const MAX_BATCHES = 20;

@Injectable()
export class CandidateRetentionService implements OnModuleInit {
  private readonly log = new Logger(CandidateRetentionService.name);

  constructor(
    private readonly retention: CandidateRetentionRepository,
    private readonly candidates: CandidatesRepository,
    private readonly files: ModuleFilesService,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register(RETENTION_QUEUE, () => this.run().then(() => undefined), { retryLimit: 2 });
    this.jobs.scheduleDaily(RETENTION_QUEUE, '50 3 * * *');
  }

  /** Returns how many candidates had their data removed. One failing candidate is logged and skipped. */
  async run(now = new Date()): Promise<number> {
    const cutoff = retentionCutoff(now);
    const skipped = new Set<string>();
    let removed = 0;
    for (let n = 0; n < MAX_BATCHES; n++) {
      const ids = (await this.retention.due(cutoff, BATCH + skipped.size)).filter((id) => !skipped.has(id));
      if (!ids.length) break;
      for (const id of ids) {
        try {
          const done = await this.retention.remove(
            id,
            retentionDueWhere(cutoff),
            () => undefined,
            (tx, file) => this.files.remove(tx, file, { actor: SYSTEM_ACTOR }),
            'retention',
            SYSTEM_ACTOR,
          );
          if (done) removed++;
          else skipped.add(id); // no longer due (new activity since the read)
        } catch (err) {
          skipped.add(id);
          this.log.error({ candidateId: id, error: (err as Error)?.name ?? 'Error' }, 'Candidate data not removed');
        }
      }
    }
    if (removed) this.log.log({ candidates: removed }, 'Candidate data removed (12 months after the last activity)');
    return removed;
  }

  /** HR, on the candidate's request: Candidates → Delete and full hiring access (a decision about every application,
      not only the caller's jobs). 409 candidate.hired / candidate.in_process / candidate.removed. */
  async removeNow(id: string, user: AuthUser, ip?: string): Promise<void> {
    if (!(await this.candidates.isVisible(id, hiringScopeOf(user)))) throw notFound('candidate');
    if (!hasFullHiringAccess(user)) {
      throw forbidden(
        'candidate.remove_not_allowed',
        'Removing a candidate’s data needs full hiring access (Jobs and Requisitions → View)',
      );
    }
    const actor = actorOf(user);
    const done = await this.retention.remove(
      id,
      {},
      assertCanRemove,
      (tx, file) => this.files.remove(tx, file, { actor, ip }),
      'request',
      actor,
    );
    if (!done) throw notFound('candidate');
  }
}
