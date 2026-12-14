import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type {
  StoredFile,
  ApplicationExit,
  ApplicationStage,
  CandidateSource,
  MailStatus,
  Prisma,
} from '../../../generated/prisma/client.js';
import { AppError, conflict, notFound } from '../../../shared/errors/app-error.js';
import { appliedHistory } from '../domain/application.rules.js';
import { APPLICATION_SUMMARY, STAGE_HISTORY } from './applications.repository.js';
import type { HiringScope } from '../domain/job-scope.js';
import { candidateSearch } from './candidate-search.js';
import { applicationInScope, candidateInScope } from './job-scope.where.js';
import { PERSON } from './requisitions.repository.js';

export interface CandidateData {
  name: string;
  email: string;
  phone: string;
  phoneKey: string;
  locationId: string;
  currentCity: string;
  currentCompany: string;
  currentTitle: string;
  experienceYears: number;
  noticeDays: number;
  /** Decimal as a string, e.g. "9000.00". */
  currentSalary: string | null;
  expectedSalary: string | null;
  currency: string;
  visaStatus: string;
  source: CandidateSource;
  referrerId: string | null;
  agency: string | null;
  cvName: string | null;
  links: string;
  tags: string[];
}

/** The columns a correction may change (BR-HIR-047) — never location, currency, consent, tags or the creator. */
export type CandidateEditData = Omit<CandidateData, 'locationId' | 'currency' | 'tags'>;

export interface CandidateFilter {
  q?: string;
  jobId?: string;
  stage?: ApplicationStage;
  exit?: ApplicationExit;
  source?: CandidateSource;
  tag?: string;
  locationId?: string;
}

const CANDIDATE = {
  id: true,
  name: true,
  email: true,
  phone: true,
  currentCompany: true,
  currentTitle: true,
  experienceYears: true,
  source: true,
  agency: true,
  tags: true,
  createdAt: true,
  location: { select: { id: true, name: true } },
  applications: { select: APPLICATION_SUMMARY, orderBy: { appliedAt: 'desc' } },
} as const satisfies Prisma.CandidateSelect;

const CANDIDATE_DETAIL = {
  ...CANDIDATE,
  currentCity: true,
  noticeDays: true,
  currentSalary: true,
  expectedSalary: true,
  currency: true,
  visaStatus: true,
  agency: true,
  cvName: true,
  cvFile: { select: { id: true, originalName: true, contentType: true, sizeBytes: true, createdAt: true } },
  links: true,
  consentGivenAt: true,
  removedAt: true,
  updatedAt: true,
  referrer: PERSON,
  createdBy: PERSON,
  notes: { select: { id: true, text: true, at: true, author: PERSON }, orderBy: { at: 'desc' } },
  applications: {
    select: { ...APPLICATION_SUMMARY, history: STAGE_HISTORY },
    orderBy: { appliedAt: 'desc' },
  },
} as const satisfies Prisma.CandidateSelect;

export type CandidateRecord = Prisma.CandidateGetPayload<{ select: typeof CANDIDATE }>;
export type CandidateDetailRecord = Prisma.CandidateGetPayload<{ select: typeof CANDIDATE_DETAIL }>;

/* A candidate as the caller may see them: without full hiring access, only their applications on the caller's own
   jobs are included (BR-HIR-022) — applications to other teams' jobs are not theirs to read. */
const listSelect = (scope: HiringScope) =>
  ({
    ...CANDIDATE,
    applications: { ...CANDIDATE.applications, where: applicationInScope(scope) },
  }) satisfies Prisma.CandidateSelect;

const detailSelect = (scope: HiringScope) =>
  ({
    ...CANDIDATE_DETAIL,
    applications: { ...CANDIDATE_DETAIL.applications, where: applicationInScope(scope) },
  }) satisfies Prisma.CandidateSelect;

const AUDIT = { module: 'Hiring', entityType: 'candidate' } as const;

type Tx = Prisma.TransactionClient;

/* The only place the hiring module touches Prisma for candidates. Full hiring access sees every candidate; anyone
   else only candidates on their own jobs (BR-HIR-022; panelists and referrers arrive in step 4). Writes run in a transaction with
   their audit row; salary amounts never go into the audit log (spec Q8). */
@Injectable()
export class CandidatesRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(scope: HiringScope, filter: CandidateFilter, page: number, pageSize: number) {
    // Job, stage and exit filters look only at applications the caller may see, so they reveal nothing about other
    // jobs. A stage alone means still in the pipeline there; with an exit, closed out from there.
    const app: Prisma.ApplicationWhereInput = {
      ...applicationInScope(scope),
      ...(filter.jobId && { jobId: filter.jobId }),
      ...(filter.stage && { stage: filter.stage }),
      ...((filter.stage || filter.exit) && { exit: filter.exit ?? null }),
    };
    const where: Prisma.CandidateWhereInput = {
      AND: [
        candidateInScope(scope),
        // Q10: a removed candidate is not listed (their applications still count on jobs and in reports).
        { removedAt: null },
        filter.q ? candidateSearch(filter.q) : {},
        filter.jobId || filter.stage || filter.exit ? { applications: { some: app } } : {},
        filter.source ? { source: filter.source } : {},
        filter.tag ? { tags: { has: filter.tag } } : {},
        filter.locationId ? { locationId: filter.locationId } : {},
      ],
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.candidate.findMany({
        where,
        select: listSelect(scope),
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.candidate.count({ where }),
    ]);
    return { items, total };
  }

  /** The Candidates page counts, over the candidates the caller may list (BR-HIR-022) and only the applications
      they may see, so nothing is counted from another job. */
  async summary(scope: HiringScope, locationId?: string) {
    const inLocation: Prisma.CandidateWhereInput = locationId ? { locationId } : {};
    const candidates: Prisma.CandidateWhereInput = { AND: [candidateInScope(scope), inLocation, { removedAt: null }] };
    const withApplication = (where: Prisma.ApplicationWhereInput): Prisma.CandidateWhereInput => ({
      AND: [candidates, { applications: { some: { AND: [applicationInScope(scope), where] } } }],
    });
    const [total, inPipeline, hired, rejected] = await this.prisma.$transaction([
      this.prisma.candidate.count({ where: candidates }),
      this.prisma.candidate.count({ where: withApplication({ exit: null, stage: { not: 'HIRED' } }) }),
      this.prisma.candidate.count({ where: withApplication({ exit: null, stage: 'HIRED' }) }),
      this.prisma.application.count({
        where: { AND: [applicationInScope(scope), { exit: 'REJECTED' }, { candidate: inLocation }] },
      }),
    ]);
    return { total, inPipeline, hired, rejected };
  }

  /** A candidate the caller may see (BR-HIR-022), or null. */
  findVisible(id: string, scope: HiringScope) {
    return this.prisma.candidate.findFirst({
      where: { AND: [{ id }, candidateInScope(scope)] },
      select: detailSelect(scope),
    });
  }

  /** BR-HIR-053: the candidate's current CV file, when the caller may see the candidate (null: not visible). */
  cvOf(id: string, scope: HiringScope) {
    return this.prisma.candidate.findFirst({
      where: { AND: [{ id }, candidateInScope(scope)] },
      select: { cvFile: true },
    });
  }

  /** BR-HIR-053: a new CV, one per candidate. The candidate row is locked so two uploads do not race; `record` writes
      the file row in this transaction; the old file, if any, is removed last (its row, then its bytes) — if they
      cannot be deleted nothing changes. The audit row has file ids and the size, never the file name. */
  setCv(
    id: string,
    scope: HiringScope,
    record: (tx: Tx) => Promise<{ id: string; originalName: string; sizeBytes: number }>,
    remove: (tx: Tx, file: StoredFile) => Promise<void>,
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const before = await this.lockVisible(tx, id, scope);
      const file = await record(tx);
      await tx.candidate.update({ where: { id }, data: { cvFileId: file.id, cvName: file.originalName } });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'candidate.cv_uploaded',
          entityId: id,
          ...(before.cvFile && { before: { fileId: before.cvFile.id } }),
          after: { fileId: file.id, sizeBytes: file.sizeBytes },
        },
        tx,
      );
      if (before.cvFile) await remove(tx, before.cvFile);
      return tx.candidate.findUniqueOrThrow({ where: { id }, select: detailSelect(scope) });
    });
  }

  /** The CV of an accepted careers page application (B2b), in the caller's transaction: only when the candidate has
      none (D5 — an existing candidate's details are never overwritten). `record` writes the file's row; returns
      false, writing nothing, when the candidate already has a CV. */
  async attachCvIfNoneIn(
    tx: Tx,
    id: string,
    record: (tx: Tx) => Promise<StoredFile>,
    actor: AuditActor,
  ): Promise<boolean> {
    const [row] = await tx.$queryRaw<{ cv_file_id: string | null }[]>`
      SELECT cv_file_id FROM candidates WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row || row.cv_file_id) return false;
    const file = await record(tx);
    await tx.candidate.update({ where: { id }, data: { cvFileId: file.id, cvName: file.originalName } });
    await this.audit.record(
      {
        ...AUDIT,
        actor,
        action: 'candidate.cv_uploaded',
        entityId: id,
        after: { fileId: file.id, sizeBytes: file.sizeBytes, from: 'careers_page' },
      },
      tx,
    );
    return true;
  }

  /** BR-HIR-053: removes the CV (locked as above); the file row and bytes go last. 404 candidate_cv.not_found when
      there is none. */
  clearCv(id: string, scope: HiringScope, remove: (tx: Tx, file: StoredFile) => Promise<void>, actor: AuditActor) {
    return this.prisma.$transaction(async (tx) => {
      const before = await this.lockVisible(tx, id, scope);
      if (!before.cvFile) throw cvNotFound();
      await tx.candidate.update({ where: { id }, data: { cvFileId: null, cvName: null } });
      await this.audit.record(
        { ...AUDIT, actor, action: 'candidate.cv_removed', entityId: id, before: { fileId: before.cvFile.id } },
        tx,
      );
      await remove(tx, before.cvFile);
      return tx.candidate.findUniqueOrThrow({ where: { id }, select: detailSelect(scope) });
    });
  }

  /** Locks the candidate row, then re-reads it in the caller's scope (404 when it left it meanwhile). */
  private async lockVisible(tx: Tx, id: string, scope: HiringScope) {
    await tx.$queryRaw`SELECT id FROM candidates WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.candidate.findFirst({
      where: { AND: [{ id }, candidateInScope(scope)] },
      select: { id: true, cvFile: true },
    });
    if (!c) throw notFound('candidate');
    return c;
  }

  isVisible(id: string, scope: HiringScope): Promise<boolean> {
    if (scope.all) return Promise.resolve(true);
    return this.prisma.candidate.count({ where: { AND: [{ id }, candidateInScope(scope)] } }).then((n) => n > 0);
  }

  /** Candidates with the same email or phone key (BR-HIR-007). */
  duplicates(keys: { email: string | null; phoneKey: string | null }) {
    const or: Prisma.CandidateWhereInput[] = [];
    if (keys.email) or.push({ email: keys.email });
    if (keys.phoneKey) or.push({ phoneKey: keys.phoneKey });
    if (!or.length) return Promise.resolve([]);
    return this.prisma.candidate.findMany({
      where: { OR: or, removedAt: null },
      select: { id: true, name: true, email: true, phone: true },
      orderBy: { createdAt: 'asc' },
      take: 5,
    });
  }

  /* ---------------------------------------------------------------- reference checks */

  location(id: string) {
    return this.prisma.location.findUnique({ where: { id }, select: { id: true, currency: true } });
  }

  async isActiveEmployee(id: string): Promise<boolean> {
    const e = await this.prisma.employee.findUnique({ where: { id }, select: { employmentStatus: true } });
    return e?.employmentStatus === 'ACTIVE';
  }

  /* ---------------------------------------------------------------- writes */

  /** Adds the candidate with their consent time, the first note and, when jobId is given, the application. */
  create(data: CandidateData, note: string | null, jobId: string | null, actor: AuditActor, scope: HiringScope) {
    return this.prisma.$transaction(async (tx) => {
      const { id } = await this.createIn(tx, data, note, jobId, actor);
      return tx.candidate.findUniqueOrThrow({ where: { id }, select: detailSelect(scope) });
    });
  }

  /** `create` in the caller's transaction (accepting an application from the careers page, B2b). `consentGivenAt`:
      when the candidate consented (the apply form's time), else now. */
  async createIn(
    tx: Tx,
    data: CandidateData,
    note: string | null,
    jobId: string | null,
    actor: AuditActor,
    consentGivenAt = new Date(),
  ): Promise<{ id: string; applicationId: string | null }> {
    const { id } = await tx.candidate
      .create({
        data: { ...data, consentGivenAt, createdById: actor.id! },
        select: { id: true },
      })
      .catch(uniqueEmail);
    if (note) await tx.candidateNote.create({ data: { candidateId: id, text: note, authorId: actor.id! } });
    let applicationId: string | null = null;
    if (jobId) {
      ({ id: applicationId } = await tx.application.create({
        data: {
          candidateId: id,
          jobId,
          createdById: actor.id!,
          history: { create: { ...appliedHistory, actorId: actor.id, actorLabel: actor.label } },
        },
        select: { id: true },
      }));
    }
    await this.audit.record(
      {
        ...AUDIT,
        actor,
        action: 'candidate.created',
        entityId: id,
        after: auditable(data, jobId),
      },
      tx,
    );
    return { id, applicationId };
  }

  setTags(before: CandidateDetailRecord, tags: string[], actor: AuditActor, scope: HiringScope) {
    return this.prisma.$transaction(async (tx) => {
      await tx.candidate.update({ where: { id: before.id }, data: { tags } });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'candidate.tags_changed',
          entityId: before.id,
          before: { tags: before.tags },
          after: { tags },
        },
        tx,
      );
      return tx.candidate.findUniqueOrThrow({ where: { id: before.id }, select: detailSelect(scope) });
    });
  }

  /** BR-HIR-047: a correction, guarded by updatedAt. Emails not yet sent (outbox drafts, queued, failed) follow a new
      name or address — except those with a private link, which are skipped when the address changes. The audit row names the fields, never their values (contact details, salary — Q8). */
  update(
    before: CandidateDetailRecord,
    data: CandidateEditData,
    changed: string[],
    actor: AuditActor,
    scope: HiringScope,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.candidate
        .updateMany({ where: { id: before.id, updatedAt: before.updatedAt }, data })
        .catch(uniqueEmail);
      if (count === 0) {
        throw conflict('candidate.changed', 'This candidate was changed by someone else. Reload and try again.');
      }
      const unsent = { candidateId: before.id, status: { in: ['DRAFT', 'QUEUED', 'FAILED'] as MailStatus[] } };
      // A private link (offer, documents) was made for the person at the old address: it is never sent to a new one
      // (security check M1 — an edited address must not receive someone's signing link). Those emails are skipped;
      // HR sends the offer again, which issues a fresh link and ends the old one.
      let linkEmailsSkipped = 0;
      if (changed.includes('email')) {
        const withLinks = await tx.mailMessage.findMany({
          where: { ...unsent, linksCipher: { not: null } },
          select: { id: true },
        });
        if (withLinks.length) {
          const ids = withLinks.map((m) => m.id);
          ({ count: linkEmailsSkipped } = await tx.mailMessage.updateMany({
            where: { id: { in: ids }, status: { in: ['DRAFT', 'QUEUED', 'FAILED'] } },
            data: { status: 'SKIPPED', errorCode: 'mail.recipient_changed', linksCipher: null },
          }));
          for (const id of ids) {
            await this.audit.record(
              {
                ...AUDIT,
                entityType: 'mail_message',
                entityId: id,
                actor,
                action: 'mail.superseded',
                after: { reason: 'recipient_changed', candidateId: before.id },
              },
              tx,
            );
          }
        }
      }
      let unsentEmails = 0;
      if (changed.includes('name') || changed.includes('email')) {
        ({ count: unsentEmails } = await tx.mailMessage.updateMany({
          where: unsent,
          data: { toName: data.name, toAddress: data.email },
        }));
      }
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'candidate.updated',
          entityId: before.id,
          after: { fields: changed, unsentEmailsRedirected: unsentEmails, linkEmailsSkipped },
        },
        tx,
      );
      return tx.candidate.findUniqueOrThrow({ where: { id: before.id }, select: detailSelect(scope) });
    });
  }

  addNote(candidateId: string, text: string, actor: AuditActor, scope: HiringScope) {
    return this.prisma.$transaction(async (tx) => {
      const { id } = await tx.candidateNote.create({
        data: { candidateId, text, authorId: actor.id! },
        select: { id: true },
      });
      await tx.candidate.update({ where: { id: candidateId }, data: { updatedAt: new Date() } });
      // The note text stays on the candidate; the audit row records that a note was added.
      await this.audit.record(
        { ...AUDIT, actor, action: 'candidate.note_added', entityId: candidateId, after: { noteId: id } },
        tx,
      );
      return tx.candidate.findUniqueOrThrow({ where: { id: candidateId }, select: detailSelect(scope) });
    });
  }

  /** A salary view (security.md §7: views of salary records are audited). */
  recordSalaryView(candidateId: string, actor: AuditActor) {
    return this.audit.record({ ...AUDIT, actor, action: 'candidate.salary_viewed', entityId: candidateId });
  }
}

/** Audit-friendly copy: no salary amounts (Q8), only whether they were given. */
/** Q10 (2026-12-11): the audit row of a new candidate names the fields given, never their values, so nothing personal
    outlives the candidate's removal in the append-only audit log. Location, source and job are kept (not personal). */
function auditable(d: CandidateData, jobId: string | null): Prisma.InputJsonObject {
  const given = (Object.keys(d) as (keyof CandidateData)[]).filter((k) => {
    const v = d[k];
    return k !== 'phoneKey' && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);
  });
  return { fields: given, locationId: d.locationId, source: d.source, jobId };
}

export const cvNotFound = () => new AppError('candidate_cv.not_found', 'This candidate has no CV file', 404);

/** The unique email index catches a duplicate added at the same moment as ours. */
function uniqueEmail(e: unknown): never {
  if ((e as { code?: string }).code === 'P2002') {
    throw conflict('candidate.duplicate', 'Someone with this email is already in the system');
  }
  throw e;
}
