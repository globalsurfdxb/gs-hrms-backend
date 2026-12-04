import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../core/database/prisma.service.js';

/* What onboarding reads about an accepted offer (hiring step 9b, onboarding O1a): the joiner, the job and the offer
   lines for the wizard's prefill (frontend `lib/hiringHandoff.ts`). Read-only. */

const HANDOFF = {
  id: true,
  code: true,
  status: true,
  employeeId: true,
  currency: true,
  joiningDate: true,
  locationId: true,
  companyId: true,
  lines: { orderBy: { position: 'asc' as const }, select: { label: true, amount: true } },
  application: {
    select: {
      candidate: { select: { id: true, name: true, email: true, phone: true, experienceYears: true } },
      job: {
        select: {
          id: true,
          code: true,
          requisition: {
            select: {
              title: true,
              departmentId: true,
              designationId: true,
              employmentType: true,
              hiringManagerId: true,
            },
          },
        },
      },
    },
  },
} as const;

@Injectable()
export class HandoffRepository {
  constructor(private readonly prisma: PrismaService) {}

  offer(id: string) {
    return this.prisma.offer.findUnique({ where: { id }, select: HANDOFF });
  }

  /** Accepted offers not yet linked to an employee, soonest joining first. */
  acceptedNotLinked() {
    return this.prisma.offer.findMany({
      where: { status: 'ACCEPTED', employeeId: null },
      orderBy: [{ joiningDate: 'asc' }, { code: 'asc' }],
      take: 200,
      select: HANDOFF,
    });
  }
}
