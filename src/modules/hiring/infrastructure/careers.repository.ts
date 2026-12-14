import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { CAREERS_LIST_LIMIT } from '../domain/careers.js';

/* Reads for the public careers page (BR-HIR-067). Only the public fields are selected (D4): never the budget, the
   requisition, the hiring manager, the recruiter, the panel or anything about candidates. The query keeps only OPEN,
   listed jobs whose closing date is no earlier than yesterday (UTC); the exact day is decided in the job's own
   timezone by the service (`onCareersPage`). */

const CAREERS_JOB = {
  code: true,
  status: true,
  listed: true,
  description: true,
  skills: true,
  expMin: true,
  expMax: true,
  qualifications: true,
  closingDate: true,
  createdAt: true,
  requisition: {
    select: {
      title: true,
      employmentType: true,
      company: { select: { name: true } },
      department: { select: { name: true } },
      // The timezone decides the closing day; never returned.
      location: { select: { id: true, name: true, city: true, timezone: true } },
    },
  },
} as const satisfies Prisma.JobSelect;

export type CareersJobRecord = Prisma.JobGetPayload<{ select: typeof CAREERS_JOB }>;

/** OPEN, listed, and not closed before yesterday in UTC (every location is within a day of UTC). */
const shown = (now: Date): Prisma.JobWhereInput => ({
  status: 'OPEN',
  listed: true,
  closingDate: { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)) },
});

@Injectable()
export class CareersRepository {
  constructor(private readonly prisma: PrismaService) {}

  list(now: Date, locationId?: string): Promise<CareersJobRecord[]> {
    return this.prisma.job.findMany({
      where: { ...shown(now), ...(locationId ? { requisition: { locationId } } : {}) },
      select: CAREERS_JOB,
      orderBy: [{ createdAt: 'desc' }, { code: 'asc' }],
      take: CAREERS_LIST_LIMIT,
    });
  }

  byCode(code: string, now: Date): Promise<CareersJobRecord | null> {
    return this.prisma.job.findFirst({ where: { code, ...shown(now) }, select: CAREERS_JOB });
  }

  /** For applying (BR-HIR-068): the job's id with what decides whether it is shown — the id is never returned. */
  forApply(code: string, now: Date) {
    return this.prisma.job.findFirst({
      where: { code, ...shown(now) },
      select: {
        id: true,
        status: true,
        listed: true,
        closingDate: true,
        requisition: { select: { location: { select: { timezone: true } } } },
      },
    });
  }
}
