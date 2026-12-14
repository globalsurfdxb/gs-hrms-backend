import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { ModuleFilesService } from '../../../core/files/application/module-files.service.js';
import type { StoredFile } from '../../../generated/prisma/client.js';
import { AppError, notFound } from '../../../shared/errors/app-error.js';
import type { ListInboundApplicationsQuery } from '../api/dto/inbound-application.dto.js';
import {
  InboundApplicationResponse,
  type InboundApplicationListResponse,
} from '../api/dto/inbound-application.response.js';
import { assertCanApply } from '../domain/application.rules.js';
import { checkCandidateInput, duplicateKeys } from '../domain/candidate.rules.js';
import { assertCanAccept, assertUndecided, careersNote } from '../domain/inbound-application.js';
import type { HiringScope } from '../domain/job-scope.js';
import { ApplicationsRepository } from '../infrastructure/applications.repository.js';
import { CandidatesRepository } from '../infrastructure/candidates.repository.js';
import {
  InboundApplicationsRepository,
  type InboundRecord,
} from '../infrastructure/inbound-applications.repository.js';
import { hiringScopeOf } from './hiring-access.js';

/* HR's inbox of applications from the careers page (job distribution B2b, BR-HIR-069; JOB_DISTRIBUTION_PLAN.md D5).
   Candidates → View to see, Candidates → Add to accept or discard; without full hiring access only applications to
   the caller's own jobs (BR-HIR-022) — another is a 404. Accepting runs the add-candidate rules (BR-HIR-007/008, job
   OPEN) in one transaction: a new candidate on the job with the source, consent time, CV and message, or — when the
   email or phone matches a candidate on file — that candidate is added to the job without changing their details
   (their CV is kept; one is copied only when they have none). A match the caller may not see is refused like adding
   them by hand. */
@Injectable()
export class InboundApplicationsService {
  constructor(
    private readonly inbound: InboundApplicationsRepository,
    private readonly candidates: CandidatesRepository,
    private readonly applications: ApplicationsRepository,
    private readonly files: ModuleFilesService,
  ) {}

  async list(q: ListInboundApplicationsQuery, user: AuthUser): Promise<InboundApplicationListResponse> {
    const scope = hiringScopeOf(user);
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 50;
    const { items, total } = await this.inbound.list(
      scope,
      { jobId: q.jobId, status: q.status ?? 'NEW' },
      page,
      pageSize,
    );
    const rows = await Promise.all(
      items.map(async (r) => InboundApplicationResponse.from(r, await this.match(r, scope))),
    );
    return { items: rows, total, page, pageSize };
  }

  async get(id: string, user: AuthUser): Promise<InboundApplicationResponse> {
    const scope = hiringScopeOf(user);
    const r = await this.inbound.findVisible(id, scope);
    if (!r) throw notFound('inbound_application');
    return InboundApplicationResponse.from(r, await this.match(r, scope));
  }

  /** The CV, only once the malware scan passed it (409 file.scan_pending / file.infected); audited as a download. */
  async cv(id: string, user: AuthUser, ip?: string): Promise<{ file: StoredFile; bytes: Buffer }> {
    const file = await this.inbound.cvOf(id, hiringScopeOf(user));
    if (!file) throw notFound('inbound_application');
    return { file, bytes: await this.files.read(file, { actor: actorOf(user), ip }) };
  }

  /** BR-HIR-069: the candidate (new or matched) on the job at Applied. */
  async accept(id: string, user: AuthUser, ip?: string): Promise<InboundApplicationResponse> {
    const scope = hiringScopeOf(user);
    const actor = actorOf(user);
    const r = await this.inbound.findVisible(id, scope);
    if (!r) throw notFound('inbound_application');
    assertCanAccept({ status: r.status, scanStatus: r.cvFile.scanStatus });
    const job = await this.applications.job(r.job.id, scope);
    if (!job) throw notFound('inbound_application');

    const dup = await this.firstMatch(r);
    if (dup && !(await this.candidates.isVisible(dup.id, scope))) {
      throw new AppError(
        'candidate.duplicate',
        'Someone with this email or phone number is already in the system. Ask HR or the Talent Acquisition team ' +
          'to accept this application.',
        409,
      );
    }
    assertCanApply(job, dup ? await this.applications.exists(dup.id, job.id) : false);
    const checked = dup
      ? null
      : checkCandidateInput({
          name: r.name,
          email: r.email,
          phone: r.phone,
          source: r.source,
          referrerId: null,
          agency: null,
          consent: true,
          tags: [],
        });

    // The CV is copied to the candidate (a CANDIDATE_CV of their own), so the application's file can be deleted later
    // without touching the candidate's. Bytes first; their row in the transaction; deleted again if not used.
    const cvFile = await this.inbound.cvOf(id, scope);
    if (!cvFile) throw notFound('inbound_application');
    const bytes = await this.files.read(cvFile, { actor, ip });
    const pending = await this.files.put({
      bytes,
      originalName: cvFile.originalName,
      contentType: cvFile.contentType,
    });
    let cvUsed = false;
    const recordCv = (tx: Parameters<typeof this.files.record>[0]) =>
      this.files
        .record(
          tx,
          pending,
          { purpose: 'CANDIDATE_CV', ownerEmployeeId: null, uploadedById: user.employeeId },
          { actor, ip },
        )
        .then((f) => ((cvUsed = true), f));

    let saved: InboundRecord;
    try {
      saved = await this.inbound.decide(
        id,
        scope,
        (row) => assertCanAccept({ status: row.status, scanStatus: row.cvFile.scanStatus }),
        async (tx) => {
          if (dup) {
            const applicationId = await this.applications.createIn(tx, dup.id, job.id, actor);
            await this.candidates.attachCvIfNoneIn(tx, dup.id, recordCv, actor);
            return { candidateId: dup.id, applicationId };
          }
          const made = await this.candidates.createIn(
            tx,
            {
              ...checked!,
              locationId: job.requisition.locationId,
              currentCity: r.currentCity,
              currentCompany: '',
              currentTitle: '',
              experienceYears: Number(r.experienceYears),
              noticeDays: r.noticeDays,
              currentSalary: null,
              expectedSalary: null,
              currency: job.requisition.location.currency,
              visaStatus: '',
              source: r.source,
              cvName: null,
              links: '',
            },
            careersNote(r.message),
            job.id,
            actor,
            r.consentAt,
          );
          await this.candidates.attachCvIfNoneIn(tx, made.id, recordCv, actor);
          return { candidateId: made.id, applicationId: made.applicationId! };
        },
        actor,
      );
    } catch (err) {
      await this.files.abandon(pending);
      throw err;
    }
    if (!cvUsed) await this.files.abandon(pending);
    return InboundApplicationResponse.from(saved, null);
  }

  /** BR-HIR-069: not taken forward; deleted later with its CV (B2c, D9). */
  async discard(id: string, user: AuthUser): Promise<InboundApplicationResponse> {
    const scope = hiringScopeOf(user);
    const saved = await this.inbound.decide(id, scope, assertUndecided, null, actorOf(user));
    return InboundApplicationResponse.from(saved, null);
  }

  /** D5: the candidate on file with the same email or phone (removed candidates are not matched), for NEW ones. */
  private async match(r: InboundRecord, scope: HiringScope) {
    if (r.status !== 'NEW') return null;
    const dup = await this.firstMatch(r);
    if (!dup) return null;
    const visible = await this.candidates.isVisible(dup.id, scope);
    return {
      candidateId: visible ? dup.id : null,
      name: visible ? dup.name : null,
      alreadyOnJob: await this.applications.exists(dup.id, r.job.id),
    };
  }

  private async firstMatch(r: Pick<InboundRecord, 'email' | 'phone'>) {
    const [dup] = await this.candidates.duplicates(duplicateKeys(r.email, r.phone));
    return dup ?? null;
  }
}
