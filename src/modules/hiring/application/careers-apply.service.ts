import { Injectable, Logger } from '@nestjs/common';
import type { AuditActor } from '../../../core/audit/audit.service.js';
import {
  checkUpload,
  ModuleFilesService,
  type MultipartUpload,
} from '../../../core/files/application/module-files.service.js';
import { TurnstileService } from '../../../core/turnstile/turnstile.service.js';
import { AppError } from '../../../shared/errors/app-error.js';
import type { ApplyDto } from '../api/dto/careers-apply.dto.js';
import {
  APPLICATIONS_PER_EMAIL_PER_DAY,
  APPLICATIONS_PER_IP_PER_HOUR,
  CAREERS_CONSENT_VERSION,
  CAREERS_CV_MAX_BYTES,
  CAREERS_CV_TYPES,
  checkApplication,
  sourceFromSrc,
} from '../domain/careers-apply.js';
import { InboundApplicationsRepository } from '../infrastructure/inbound-applications.repository.js';
import { CareersReceiptService } from './careers-receipt.service.js';
import { CareersService } from './careers.service.js';

/* Applying on the public careers page (job distribution B2a, BR-HIR-068; JOB_DISTRIBUTION_PLAN.md D5–D7, D14).
   `assertCanApply` runs in the guard, before the multipart body is read: the form is open, the job is shown, the
   Turnstile token is valid. `apply` checks the form and the CV, stores the application with its CV held PENDING and
   queues the malware scan — or, without a scanner while CAREERS_ALLOW_UNSCANNED_CVS allows it, NOT_SCANNED. Every request that gets that far has the same answer — stored, or dropped by a limit — so
   the answer never tells whether someone applied before. Audited as "Candidate (careers page)" with the IP; never the
   name, email, phone or message, in the audit or the logs. */

const CANDIDATE: AuditActor = { id: null, label: 'Candidate (careers page)' };
const HOUR = 3_600_000;

export interface ApplyReceived {
  received: true;
}
const RECEIVED: ApplyReceived = { received: true };

@Injectable()
export class CareersApplyService {
  private readonly log = new Logger(CareersApplyService.name);

  constructor(
    private readonly careers: CareersService,
    private readonly turnstile: TurnstileService,
    private readonly files: ModuleFilesService,
    private readonly inbound: InboundApplicationsRepository,
    private readonly receipts: CareersReceiptService,
  ) {}

  /** 503 careers.apply_closed, 404 careers.job_not_found, 400 careers.bot_check_failed — before the body is read. */
  async assertCanApply(code: string, token: string | undefined, ip: string | undefined): Promise<void> {
    if (!this.careers.applyOpen) throw closed();
    await this.careers.shownJobId(code);
    if (!(await this.turnstile.verify(token, ip)))
      throw new AppError('careers.bot_check_failed', 'The bot check failed. Reload the page and try again', 400);
  }

  async apply(
    code: string,
    dto: ApplyDto,
    file: MultipartUpload | undefined,
    src: string | undefined,
    ip: string | undefined,
    now = new Date(),
  ): Promise<ApplyReceived> {
    if (!this.careers.applyOpen) throw closed();
    const jobId = await this.careers.shownJobId(code, now);
    const form = checkApplication({ ...dto, consent: dto.consent === 'true' });
    const cv = checkUpload(file, CAREERS_CV_TYPES);
    if (cv.bytes.byteLength > CAREERS_CV_MAX_BYTES)
      throw new AppError('file.too_large', 'The CV must be 5 MB or smaller', 413);

    if (
      (await this.inbound.countByEmail(form.email, new Date(now.getTime() - 24 * HOUR))) >=
      APPLICATIONS_PER_EMAIL_PER_DAY
    ) {
      await this.inbound.recordDropped(jobId, 'email_limit', CANDIDATE, ip);
      return RECEIVED;
    }
    if (ip && (await this.inbound.countFromIp(ip, new Date(now.getTime() - HOUR))) >= APPLICATIONS_PER_IP_PER_HOUR) {
      await this.inbound.recordDropped(jobId, 'ip_limit', CANDIDATE, ip);
      return RECEIVED;
    }

    const scan = this.careers.scansCvs;
    const pending = await this.files.put(cv);
    let stored: { id: string; cvFileId: string };
    try {
      stored = await this.inbound.receive(
        {
          jobId,
          source: sourceFromSrc(src),
          ...form,
          consentAt: now,
          consentVersion: CAREERS_CONSENT_VERSION,
        },
        (tx) =>
          this.files.record(
            tx,
            pending,
            { purpose: 'CAREERS_CV', ownerEmployeeId: null, uploadedById: null, scan },
            { actor: CANDIDATE, ip },
          ),
        CANDIDATE,
        ip,
      );
    } catch (err) {
      await this.files.abandon(pending);
      throw err;
    }
    // A failed queueing is picked up by the scan sweep (every 10 minutes); the application is stored either way.
    if (scan)
      await this.files
        .requestScan(stored.cvFileId)
        .catch((err: unknown) =>
          this.log.warn({ error: (err as Error)?.name ?? 'Error', fileId: stored.cvFileId }, 'CV scan not queued'),
        );
    // B2c (D8): the confirmation email, when HR turned it on. Never fails or changes the answer.
    await this.receipts.request(stored.id);
    return RECEIVED;
  }
}

const closed = () =>
  new AppError('careers.apply_closed', 'Online applications are not open yet. See the job page for how to apply', 503);
