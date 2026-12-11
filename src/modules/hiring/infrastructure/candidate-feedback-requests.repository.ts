import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { notFound } from '../../../shared/errors/app-error.js';
import { feedbackVersionFor } from '../domain/candidate-feedback-request.js';
import type { HiringScope } from '../domain/job-scope.js';
import { applicationInScope } from './job-scope.where.js';
import { PERSON } from './requisitions.repository.js';

type Tx = Prisma.TransactionClient;

/* Candidate feedback requests and answers (Q28 B3, BR-HIR-060…063). The only file that touches these tables. HR reads go
   through the application's BR-HIR-022 scope in the query; the answers and remarks are selected only when the caller
   may see them (BR-HIR-063) — never fetched and then dropped. Every change takes the request's row lock, re-checks the
   rules there and writes its audit row in the same transaction. Audit rows never carry the token, a choice or the
   remarks. */

const AUDIT = { module: 'Hiring', entityType: 'candidate_feedback' } as const;

const QUESTIONS = {
  orderBy: { position: 'asc' },
  select: {
    id: true,
    position: true,
    text: true,
    type: true,
    required: true,
    minPicks: true,
    maxPicks: true,
    choices: { orderBy: { position: 'asc' }, select: { id: true, text: true } },
  },
} as const satisfies Prisma.CandidateFeedbackFormVersion$questionsArgs;

const REQUEST = {
  id: true,
  status: true,
  linkIssuedAt: true,
  resendCount: true,
  openedAt: true,
  submittedAt: true,
  remarksClearedAt: true,
  skippedAt: true,
  skippedBy: PERSON,
  createdAt: true,
  updatedAt: true,
  interview: { select: { id: true, round: true, startsAt: true, timezone: true, mode: true, link: true } },
  application: {
    select: {
      id: true,
      candidate: { select: { id: true, name: true, removedAt: true } },
      job: { select: { id: true, code: true, requisition: { select: { title: true } } } },
    },
  },
  version: { select: { id: true, version: true, form: { select: { id: true, name: true } } } },
} as const satisfies Prisma.CandidateFeedbackRequestSelect;

/** BR-HIR-063: only for full hiring access. */
const ANSWERS = {
  remarks: true,
  answers: { select: { questionId: true, choiceId: true } },
} as const satisfies Prisma.CandidateFeedbackRequestSelect;

const DETAIL_VERSION = {
  version: { select: { ...REQUEST.version.select, remarksLabel: true, questions: QUESTIONS } },
} as const satisfies Prisma.CandidateFeedbackRequestSelect;

export type FeedbackRequestRecord = Prisma.CandidateFeedbackRequestGetPayload<{ select: typeof REQUEST }> &
  Partial<Prisma.CandidateFeedbackRequestGetPayload<{ select: typeof ANSWERS }>>;
export type FeedbackRequestDetailRecord = FeedbackRequestRecord &
  Prisma.CandidateFeedbackRequestGetPayload<{ select: typeof DETAIL_VERSION }>;

/** What the candidate's page shows: company, job title, round, date, the questions — nothing about the panel, stage or
    the candidate. */
const FOR_LINK = {
  id: true,
  status: true,
  linkIssuedAt: true,
  openedAt: true,
  interview: { select: { round: true, startsAt: true, timezone: true } },
  application: {
    select: {
      id: true,
      candidate: { select: { removedAt: true } },
      job: { select: { requisition: { select: { title: true, company: { select: { name: true } } } } } },
    },
  },
  version: { select: { remarksLabel: true, questions: QUESTIONS } },
} as const satisfies Prisma.CandidateFeedbackRequestSelect;

export type FeedbackLinkRecord = Prisma.CandidateFeedbackRequestGetPayload<{ select: typeof FOR_LINK }>;

/** The request as it stands under its row lock. */
const LOCKED = {
  id: true,
  status: true,
  linkTokenHash: true,
  linkIssuedAt: true,
  interview: { select: { startsAt: true, timezone: true } },
  application: { select: { candidate: { select: { removedAt: true } } } },
  version: { select: { questions: QUESTIONS } },
} as const satisfies Prisma.CandidateFeedbackRequestSelect;

export type LockedFeedbackRequest = Prisma.CandidateFeedbackRequestGetPayload<{ select: typeof LOCKED }>;

export interface FeedbackRequestFilter {
  candidateId?: string;
  applicationId?: string;
  interviewId?: string;
  jobId?: string;
}

/** The request made when an interview is completed — returned to HR once, with the link. */
export interface CreatedFeedbackRequest {
  id: string;
  linkIssuedAt: Date;
  timezone: string;
}

@Injectable()
export class CandidateFeedbackRequestsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /* ---------------------------------------------------------------- HR (scoped, BR-HIR-022) */

  list(scope: HiringScope, f: FeedbackRequestFilter, withAnswers: boolean) {
    return this.prisma.candidateFeedbackRequest.findMany({
      where: {
        AND: [
          { application: applicationInScope(scope) },
          f.candidateId ? { application: { candidateId: f.candidateId } } : {},
          f.applicationId ? { applicationId: f.applicationId } : {},
          f.interviewId ? { interviewId: f.interviewId } : {},
          f.jobId ? { application: { jobId: f.jobId } } : {},
        ],
      },
      select: withAnswers ? { ...REQUEST, ...ANSWERS } : REQUEST,
      orderBy: [{ interview: { startsAt: 'desc' } }, { id: 'asc' }],
      take: 200,
    }) as Promise<FeedbackRequestRecord[]>;
  }

  findVisible(id: string, scope: HiringScope, withAnswers: boolean) {
    return this.prisma.candidateFeedbackRequest.findFirst({
      where: { AND: [{ id }, { application: applicationInScope(scope) }] },
      select: withAnswers ? { ...REQUEST, ...ANSWERS, ...DETAIL_VERSION } : { ...REQUEST, ...DETAIL_VERSION },
    }) as Promise<FeedbackRequestDetailRecord | null>;
  }

  /** BR-HIR-060, inside the transaction that completes the interview: one request when the job has a form, the round
      is ticked and the candidate is not removed, with the form's current version. Null when none is asked. */
  async createOnComplete(
    tx: Tx,
    interviewId: string,
    tokenHash: string,
    actor: AuditActor,
  ): Promise<CreatedFeedbackRequest | null> {
    const i = await tx.interview.findUniqueOrThrow({
      where: { id: interviewId },
      select: {
        round: true,
        timezone: true,
        applicationId: true,
        application: {
          select: {
            candidate: { select: { removedAt: true } },
            job: {
              select: {
                candidateFeedbackRounds: true,
                candidateFeedbackForm: {
                  select: { id: true, versions: { orderBy: { version: 'desc' }, take: 1, select: { id: true } } },
                },
              },
            },
          },
        },
      },
    });
    const form = i.application.job.candidateFeedbackForm;
    const versionId = feedbackVersionFor({
      form: form ? { currentVersionId: form.versions[0]?.id ?? null } : null,
      rounds: i.application.job.candidateFeedbackRounds,
      round: i.round,
      candidateRemoved: i.application.candidate.removedAt !== null,
    });
    if (!versionId) return null;
    const now = new Date();
    const { id } = await tx.candidateFeedbackRequest.create({
      data: { interviewId, applicationId: i.applicationId, versionId, linkTokenHash: tokenHash, linkIssuedAt: now },
      select: { id: true },
    });
    await this.audit.record(
      {
        ...AUDIT,
        actor,
        action: 'candidate_feedback.requested',
        entityId: id,
        after: { interviewId, formId: form!.id, versionId, link: 'issued' },
      },
      tx,
    );
    return { id, linkIssuedAt: now, timezone: i.timezone };
  }

  /** BR-HIR-061: a new link (the old one stops working); the request stays OPEN. */
  resend(id: string, tokenHash: string, check: (r: LockedFeedbackRequest) => void, actor: AuditActor) {
    return this.locked(id, check, async (tx, r) => {
      await tx.candidateFeedbackRequest.update({
        where: { id },
        data: { linkTokenHash: tokenHash, linkIssuedAt: new Date(), resendCount: { increment: 1 } },
      });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'candidate_feedback.resent',
          entityId: id,
          after: { link: 'issued' },
          before: { status: r.status },
        },
        tx,
      );
    });
  }

  /** HR stop asking: the link ends. */
  skip(id: string, check: (r: LockedFeedbackRequest) => void, actor: AuditActor) {
    return this.locked(id, check, async (tx) => {
      await tx.candidateFeedbackRequest.update({
        where: { id },
        data: { status: 'SKIPPED', skippedAt: new Date(), skippedById: actor.id!, linkTokenHash: null },
      });
      await this.audit.record(
        { ...AUDIT, actor, action: 'candidate_feedback.skipped', entityId: id, after: { status: 'SKIPPED' } },
        tx,
      );
    });
  }

  /* ---------------------------------------------------------------- the reminder (D6, BR-HIR-064) */

  /** OPEN requests issued before `issuedBefore` with no reminder yet, with their interview and the feedback request
      emails already sent — the service keeps those whose email carried the current link. */
  dueForReminder(issuedBefore: Date, take: number) {
    return this.prisma.candidateFeedbackRequest.findMany({
      where: {
        status: 'OPEN',
        reminderMailAt: null,
        linkIssuedAt: { lt: issuedBefore },
        mails: { some: { trigger: 'FEEDBACK_REQUESTED', status: 'SENT' } },
      },
      select: {
        id: true,
        applicationId: true,
        linkIssuedAt: true,
        interview: { select: { round: true, startsAt: true, timezone: true, mode: true, link: true } },
        mails: {
          where: { trigger: 'FEEDBACK_REQUESTED', status: 'SENT' },
          select: { createdAt: true },
        },
      },
      orderBy: { linkIssuedAt: 'asc' },
      take,
    });
  }

  /** Marks the reminder as made — once: false when another run (or a submit, skip or removal) got there first. */
  async markReminded(id: string): Promise<boolean> {
    const { count } = await this.prisma.candidateFeedbackRequest.updateMany({
      where: { id, status: 'OPEN', reminderMailAt: null },
      data: { reminderMailAt: new Date() },
    });
    return count === 1;
  }

  /* ---------------------------------------------------------------- the candidate's link (actor = candidate) */

  findByLinkHash(tokenHash: string) {
    return this.prisma.candidateFeedbackRequest.findUnique({ where: { linkTokenHash: tokenHash }, select: FOR_LINK });
  }

  /** Every open of the link is audited with the IP; the first sets opened_at. */
  recordOpened(r: FeedbackLinkRecord, actor: AuditActor, ip?: string) {
    return this.prisma.$transaction(async (tx) => {
      if (!r.openedAt) {
        await tx.candidateFeedbackRequest.updateMany({
          where: { id: r.id, openedAt: null },
          data: { openedAt: new Date() },
        });
      }
      await this.audit.record({ ...AUDIT, actor, action: 'candidate_feedback.opened', entityId: r.id, ip }, tx);
    });
  }

  /** BR-HIR-062: the answers, once. `check` re-checks the link under the lock and returns the picks to store. Audited
      with the question ids answered and whether remarks were given — never the choices or the remarks. */
  submit(
    id: string,
    check: (r: LockedFeedbackRequest) => { questionId: string; choiceId: string }[],
    remarks: string | null,
    actor: AuditActor,
    ip?: string,
  ) {
    let picks: { questionId: string; choiceId: string }[] = [];
    return this.locked(
      id,
      (r) => (picks = check(r)),
      async (tx) => {
        if (picks.length) {
          await tx.candidateFeedbackAnswer.createMany({ data: picks.map((p) => ({ ...p, requestId: id })) });
        }
        await tx.candidateFeedbackRequest.update({
          where: { id },
          data: { status: 'ANSWERED', submittedAt: new Date(), linkTokenHash: null, remarks },
        });
        await this.audit.record(
          {
            ...AUDIT,
            actor,
            action: 'candidate_feedback.submitted',
            entityId: id,
            after: { questions: [...new Set(picks.map((p) => p.questionId))], remarksGiven: remarks !== null },
            ip,
          },
          tx,
        );
      },
    );
  }

  /* ---------------------------------------------------------------- retention (BR-HIR-065) */

  /** D8: remarks are blanked 12 months after they were submitted; the choices stay. One audit row with the count. */
  clearRemarks(submittedBefore: Date, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.candidateFeedbackRequest.updateMany({
        where: { remarks: { not: null }, submittedAt: { lt: submittedBefore } },
        data: { remarks: null, remarksClearedAt: new Date() },
      });
      if (count) {
        await this.audit.record(
          {
            ...AUDIT,
            actor,
            action: 'candidate_feedback.remarks_cleared',
            after: { requests: count, reason: 'retention' },
          },
          tx,
        );
      }
      return count;
    });
  }

  /* ---------------------------------------------------------------- helpers */

  private locked(
    id: string,
    check: (r: LockedFeedbackRequest) => void,
    work: (tx: Tx, r: LockedFeedbackRequest) => Promise<void>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM candidate_feedback_requests WHERE id = ${id}::uuid FOR UPDATE`;
      if (!rows.length) throw notFound('candidate_feedback');
      const r = await tx.candidateFeedbackRequest.findUniqueOrThrow({ where: { id }, select: LOCKED });
      check(r);
      await work(tx, r);
    });
  }
}

/** Q10 / BR-HIR-065, inside the candidate removal transaction: their OPEN requests close (link cleared) and their
    remarks are blanked. Returns how many remarks were cleared. */
export async function closeFeedbackForRemoval(tx: Tx, applicationIds: readonly string[]): Promise<number> {
  const inApps = { applicationId: { in: [...applicationIds] } };
  await tx.candidateFeedbackRequest.updateMany({
    where: { ...inApps, status: 'OPEN' },
    data: { status: 'CLOSED', linkTokenHash: null },
  });
  const { count } = await tx.candidateFeedbackRequest.updateMany({
    where: { ...inApps, remarks: { not: null } },
    data: { remarks: null, remarksClearedAt: new Date() },
  });
  return count;
}
