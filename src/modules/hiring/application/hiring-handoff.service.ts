import { Injectable, Logger } from '@nestjs/common';
import type { AuditActor } from '../../../core/audit/audit.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { HandoffRepository } from '../infrastructure/handoff.repository.js';
import { MailOutboxService } from './mail-outbox.service.js';

/** Called inside the transaction that withdraws an acceptance (BR-HIR-013 / BR-ONB-009), so a module that started
    work from the offer (onboarding) undoes it atomically — without hiring importing that module. */
export type AcceptanceWithdrawnListener = (
  offerId: string,
  actor: AuditActor,
  tx: Prisma.TransactionClient,
) => Promise<void>;

/* Hiring's side of the hand-over to onboarding (step 9b; spec hiring.md BR-HIR-018, onboarding BR-ONB-001). Exported
   through hiring.public.ts for the onboarding module — the only way it reads hiring. No access checks here: the
   onboarding module checks Onboarding and Offers permissions before calling. Never returns salary to anyone the
   caller has not cleared: onboarding shows the lines only with the Salary permission. */

export interface HandoffOffer {
  offerId: string;
  /** The application the offer belongs to (its candidate's mail log). */
  applicationId: string;
  code: string;
  status: 'DRAFT' | 'SENT' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED';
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

/** Onboarding O2 B2: the joining form email onboarding asked for — a draft for HR to send, edit or skip (the
    `StageMail` the hiring screens open). */
export interface JoiningFormMail {
  id: string;
  status: 'DRAFT' | 'QUEUED' | 'SENT' | 'FAILED' | 'SKIPPED';
  missing: string[];
}

/** Step 5a-ii PR 4 (Q19): what was collected before the offer letter. Files are never copied: onboarding links the
    same stored file (purpose PREOFFER_DOCUMENT) into a slot. Only VERIFIED items' files may be reused. */
export interface PreOfferFile {
  fileId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: Date;
}

export interface PreOfferDocuments {
  /** Items with at least one file, in checklist order. */
  items: { key: string; label: string; verified: boolean; files: PreOfferFile[] }[];
  /** The background-verification referral, when the candidate gave one. The phone is a referee's work contact (D6). */
  referral: { name: string; designation: string; phone: string; verified: boolean } | null;
}

type Row = NonNullable<Awaited<ReturnType<HandoffRepository['offer']>>>;
type PreOfferRow = NonNullable<
  NonNullable<Awaited<ReturnType<HandoffRepository['preOffer']>>>['application']['docRequest']
>;

const toPreOffer = (r: PreOfferRow): PreOfferDocuments => ({
  items: (r.filesPurgedAt ? [] : r.items)
    .filter((i) => i.files.length)
    .map((i) => ({
      key: i.key,
      label: i.label,
      verified: i.status === 'VERIFIED',
      files: i.files.map(({ file: f }) => ({
        fileId: f.id,
        fileName: f.originalName,
        contentType: f.contentType,
        sizeBytes: f.sizeBytes,
        uploadedAt: f.createdAt,
      })),
    })),
  referral:
    r.refName && r.refDesignation && r.refPhone
      ? { name: r.refName, designation: r.refDesignation, phone: r.refPhone, verified: r.refStatus === 'VERIFIED' }
      : null,
});

const toHandoff = (o: Row): HandoffOffer => {
  const job = o.application.job;
  const r = job.requisition;
  const c = o.application.candidate;
  return {
    offerId: o.id,
    applicationId: o.application.id,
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
  private readonly log = new Logger(HiringHandoffService.name);
  private readonly withdrawnListeners: AcceptanceWithdrawnListener[] = [];

  constructor(
    private readonly handoff: HandoffRepository,
    private readonly outbox: MailOutboxService,
  ) {}

  /** One offer for onboarding, whatever its status (the caller checks it is ACCEPTED and not linked); null if none. */
  async offer(offerId: string): Promise<HandoffOffer | null> {
    const o = await this.handoff.offer(offerId);
    return o ? toHandoff(o) : null;
  }

  /** Accepted offers not yet linked to an employee (the "ready for onboarding" list). */
  async acceptedNotLinked(): Promise<HandoffOffer[]> {
    return (await this.handoff.acceptedNotLinked()).map(toHandoff);
  }

  /** Step 9b (BR-ONB-015): the offer now belongs to this employee — inside onboarding's submit transaction. */
  linkHire(
    offerId: string,
    employee: { id: string; code: string },
    actor: AuditActor,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    return this.handoff.link(tx, offerId, employee, actor);
  }

  /** Q19: the offer's pre-offer documents (null when none were asked for). `tx` inside onboarding's transaction. */
  async preOfferDocuments(offerId: string, tx?: Prisma.TransactionClient): Promise<PreOfferDocuments | null> {
    const r = (await this.handoff.preOffer(offerId, tx))?.application.docRequest;
    return r ? toPreOffer(r) : null;
  }

  /** O2 B2 (BR-ONB-024): the joining form email for an ACCEPTED offer's candidate, after onboarding made a new link —
      a draft in the candidate's mail log, from "Joining form". Never fails the caller: null when there is no such
      offer or the email could not be made. */
  async joiningFormMail(
    offerId: string,
    form: { link: string; dueDate: string; documents: string },
    actor: AuditActor,
  ): Promise<JoiningFormMail | null> {
    try {
      const o = await this.handoff.offer(offerId);
      if (o?.status !== 'ACCEPTED') return null;
      const m = await this.outbox.joiningForm({ applicationId: o.application.id, actor, ...form });
      return m ? { id: m.id, status: m.status as JoiningFormMail['status'], missing: m.missing } : null;
    } catch (err) {
      this.log.error({ error: (err as Error)?.name ?? 'Error', offerId }, 'Joining form email could not be made');
      return null;
    }
  }

  /** O2 B2: the joining form link stopped working — a joining email still waiting is skipped. Never fails the caller. */
  async joiningFormClosed(offerId: string, actor: AuditActor): Promise<void> {
    try {
      const o = await this.handoff.offer(offerId);
      if (o) await this.outbox.joiningLinkClosed(o.application.id, actor);
    } catch (err) {
      this.log.error({ error: (err as Error)?.name ?? 'Error', offerId }, 'Waiting joining form emails not skipped');
    }
  }

  /** Onboarding registers here (at start-up) to discard its draft when the candidate backs out. */
  onAcceptanceWithdrawn(listener: AcceptanceWithdrawnListener): void {
    this.withdrawnListeners.push(listener);
  }

  /** Runs the listeners inside the withdraw transaction (OffersService). */
  async acceptanceWithdrawn(offerId: string, actor: AuditActor, tx: Prisma.TransactionClient): Promise<void> {
    for (const listener of this.withdrawnListeners) await listener(offerId, actor, tx);
  }
}
