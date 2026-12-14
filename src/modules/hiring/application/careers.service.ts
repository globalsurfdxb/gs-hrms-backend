import { Injectable } from '@nestjs/common';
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

const shownToday = (j: CareersJobRecord, now: Date) =>
  onCareersPage(
    { status: j.status, listed: j.listed, closingDate: dayOf(j.closingDate) },
    todayIn(j.requisition.location.timezone, now),
  );

@Injectable()
export class CareersService {
  constructor(private readonly careers: CareersRepository) {}

  async list(locationId?: string, now = new Date()): Promise<CareersListResponse> {
    const rows = await this.careers.list(now, locationId);
    return { jobs: rows.filter((j) => shownToday(j, now)).map(CareersJobSummaryResponse.from) };
  }

  async job(code: string, now = new Date()): Promise<CareersJobResponse> {
    if (!CAREERS_CODE.test(code)) throw NOT_FOUND();
    const j = await this.careers.byCode(code, now);
    if (!j || !shownToday(j, now)) throw NOT_FOUND();
    return CareersJobResponse.fromDetail(j);
  }
}
