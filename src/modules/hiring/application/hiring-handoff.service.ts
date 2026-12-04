import { Injectable } from '@nestjs/common';
import { HandoffRepository } from '../infrastructure/handoff.repository.js';

/* Hiring's side of the hand-over to onboarding (step 9b; spec hiring.md BR-HIR-018, onboarding BR-ONB-001). Exported
   through hiring.public.ts for the onboarding module — the only way it reads hiring. No access checks here: the
   onboarding module checks Onboarding and Offers permissions before calling. Never returns salary to anyone the
   caller has not cleared: onboarding shows the lines only with the Salary permission. */

export interface HandoffOffer {
  offerId: string;
  code: string;
  status: 'DRAFT' | 'SENT' | 'ACCEPTED' | 'DECLINED';
  /** Set once onboarding links the employee (O1b). */
  employeeId: string | null;
  currency: string;
  joiningDate: string;
  locationId: string;
  companyId: string;
  departmentId: string;
  designationId: string | null;
  hiringManagerId: string;
  employmentType: 'FULL_TIME' | 'CONTRACT' | 'INTERN';
  jobId: string;
  jobCode: string;
  jobTitle: string;
  candidate: { id: string; name: string; email: string; phone: string; experienceYears: string };
  /** The offer's lines as written in the offer (yearly for INR offers, monthly for AED — frontend convention). */
  lines: { label: string; amount: string }[];
}

type Row = NonNullable<Awaited<ReturnType<HandoffRepository['offer']>>>;

const toHandoff = (o: Row): HandoffOffer => {
  const job = o.application.job;
  const r = job.requisition;
  const c = o.application.candidate;
  return {
    offerId: o.id,
    code: o.code,
    status: o.status,
    employeeId: o.employeeId,
    currency: o.currency,
    joiningDate: o.joiningDate.toISOString().slice(0, 10),
    locationId: o.locationId,
    companyId: o.companyId,
    departmentId: r.departmentId,
    designationId: r.designationId,
    hiringManagerId: r.hiringManagerId,
    employmentType: r.employmentType,
    jobId: job.id,
    jobCode: job.code,
    jobTitle: r.title,
    candidate: {
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      experienceYears: c.experienceYears.toString(),
    },
    lines: o.lines.map((l) => ({ label: l.label, amount: l.amount.toFixed(2) })),
  };
};

@Injectable()
export class HiringHandoffService {
  constructor(private readonly handoff: HandoffRepository) {}

  /** One offer for onboarding, whatever its status (the caller checks it is ACCEPTED and not linked); null if none. */
  async offer(offerId: string): Promise<HandoffOffer | null> {
    const o = await this.handoff.offer(offerId);
    return o ? toHandoff(o) : null;
  }

  /** Accepted offers not yet linked to an employee (the "ready for onboarding" list). */
  async acceptedNotLinked(): Promise<HandoffOffer[]> {
    return (await this.handoff.acceptedNotLinked()).map(toHandoff);
  }
}
