import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';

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
      id: true,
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
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  offer(id: string) {
    return this.prisma.offer.findUnique({ where: { id }, select: HANDOFF });
  }

  /** Step 5a-ii PR 4 (Q19): the pre-offer documents of the offer's application — items with their files and the
      referral. `tx` when read inside onboarding's transaction. */
  preOffer(offerId: string, tx: Prisma.TransactionClient = this.prisma) {
    return tx.offer.findUnique({
      where: { id: offerId },
      select: {
        application: {
          select: {
            docRequest: {
              select: {
                status: true,
                filesPurgedAt: true,
                refName: true,
                refDesignation: true,
                refPhone: true,
                refStatus: true,
                items: {
                  orderBy: { position: 'asc' },
                  select: {
                    key: true,
                    label: true,
                    status: true,
                    files: {
                      orderBy: { createdAt: 'asc' },
                      select: { file: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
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

  /** Step 9b / BR-ONB-015 / BR-HIR-018: links the accepted offer to the employee onboarding created, inside the
      caller's transaction, and notes it in the offer's and the job's history. Guarded: an offer no longer ACCEPTED, or
      already linked, refuses (409) and nothing is created. The position was already counted when the offer was
      accepted (BR-HIR-013), so the job's filled count and status do not change here. */
  async link(tx: Prisma.TransactionClient, offerId: string, employee: { id: string; code: string }, actor: AuditActor) {
    const { count } = await tx.offer.updateMany({
      where: { id: offerId, status: 'ACCEPTED', employeeId: null },
      data: { employeeId: employee.id },
    });
    if (count === 0) {
      throw conflict('onboarding.offer_linked', 'This offer is no longer accepted, or already has an employee');
    }
    await tx.offerEvent.create({
      data: {
        offerId,
        actorId: actor.id,
        actorLabel: actor.label,
        text: `Hired as ${employee.code} (onboarding submitted)`,
      },
    });
    // The job's History tab (frontend completeHire): who joined from it. The name is the new employee's.
    const linked = await tx.offer.findUniqueOrThrow({
      where: { id: offerId },
      select: { application: { select: { jobId: true } }, employee: { select: { fullName: true } } },
    });
    await tx.jobEvent.create({
      data: {
        jobId: linked.application.jobId,
        actorId: actor.id,
        actorLabel: actor.label,
        text: `Onboarding started for ${linked.employee?.fullName ?? employee.code} (${employee.code})`,
      },
    });
    await this.audit.record(
      {
        module: 'Hiring',
        entityType: 'offer',
        actor,
        action: 'offer.hire_linked',
        entityId: offerId,
        after: { employeeId: employee.id, employeeCode: employee.code },
      },
      tx,
    );
  }
}
