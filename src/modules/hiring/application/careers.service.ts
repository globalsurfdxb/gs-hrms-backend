import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.js';
import { ModuleFilesService } from '../../../core/files/application/module-files.service.js';
import { TurnstileService } from '../../../core/turnstile/turnstile.service.js';
import { AppError } from '../../../shared/errors/app-error.js';
import { dayOf, todayIn } from '../../../shared/time/calendar-day.js';
import {
  CareersJobResponse,
  CareersJobSummaryResponse,
  type CareersListResponse,
} from '../api/dto/careers.response.js';
import { CAREERS_CODE, onCareersPage } from '../domain/careers.js';
import { CareersRepository, type CareersJobRecord } from '../infrastructure/careers.repository.js';

/* The public careers page (BR-HIR-067). Nothing about a person is read, so nothing is audited. A job not shown is the
   same 404 as an unknown code (`careers.job_not_found`). */

const NOT_FOUND = () => new AppError('careers.job_not_found', 'This job is not open', 404);

type Shown = Pick<CareersJobRecord, 'status' | 'listed' | 'closingDate'> & {
  requisition: { location: { timezone: string } };
};

const shownToday = (j: Shown, now: Date) =>
  onCareersPage(
    { status: j.status, listed: j.listed, closingDate: dayOf(j.closingDate) },
    todayIn(j.requisition.location.timezone, now),
  );

@Injectable()
export class CareersService {
  private readonly log = new Logger(CareersService.name);

  constructor(
    private readonly careers: CareersRepository,
    private readonly files: ModuleFilesService,
    private readonly turnstile: TurnstileService,
    private readonly config: ConfigService<Env, true>,
  ) {
    if (this.config.get('CAREERS_ALLOW_UNSCANNED_CVS', { infer: true }) && !this.files.scanAvailable)
      this.log.warn('CAREERS_ALLOW_UNSCANNED_CVS: careers CVs are stored without a malware scan (accepted risk)');
  }

  /** BR-HIR-068: the apply form is open only with the bot check and a malware scanner configured — or, until the move
      to Azure, without a scanner when CAREERS_ALLOW_UNSCANNED_CVS accepts unscanned CVs (decided 2026-12-15). */
  get applyOpen(): boolean {
    if (!this.turnstile.available) return false;
    return this.scansCvs || this.config.get('CAREERS_ALLOW_UNSCANNED_CVS', { infer: true });
  }

  /** CVs are malware-scanned whenever a scanner is configured; otherwise stored NOT_SCANNED (only while allowed). */
  get scansCvs(): boolean {
    return this.files.scanAvailable;
  }

  /** The id of a job shown on the careers page today, for applying; the same 404 as the page otherwise. */
  async shownJobId(code: string, now = new Date()): Promise<string> {
    if (!CAREERS_CODE.test(code)) throw NOT_FOUND();
    const j = await this.careers.forApply(code, now);
    if (!j || !shownToday(j, now)) throw NOT_FOUND();
    return j.id;
  }

  async list(locationId?: string, now = new Date()): Promise<CareersListResponse> {
    const rows = await this.careers.list(now, locationId);
    return { jobs: rows.filter((j) => shownToday(j, now)).map(CareersJobSummaryResponse.from) };
  }

  async job(code: string, now = new Date()): Promise<CareersJobResponse> {
    if (!CAREERS_CODE.test(code)) throw NOT_FOUND();
    const j = await this.careers.byCode(code, now);
    if (!j || !shownToday(j, now)) throw NOT_FOUND();
    return CareersJobResponse.fromDetail(j, this.applyOpen);
  }
}
