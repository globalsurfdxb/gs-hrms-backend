import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import {
  checkUpload,
  ModuleFilesService,
  type MultipartUpload,
} from '../../../core/files/application/module-files.service.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import type { StoredFile } from '../../../generated/prisma/client.js';
import { AppError, conflict, forbidden, notFound } from '../../../shared/errors/app-error.js';
import type { ApplyToJobDto, CandidateNoteDto, CandidateTagsDto } from '../api/dto/candidate-actions.dto.js';
import type { CandidateSummaryQuery, DuplicatesQuery, ListCandidatesQuery } from '../api/dto/candidate-queries.js';
import { ApplicationDetailResponse } from '../api/dto/application.response.js';
import {
  CandidateDetailResponse,
  CandidateListResponse,
  CandidateResponse,
  CandidateSummaryResponse,
  DuplicateCandidateResponse,
} from '../api/dto/candidate.response.js';
import type { CreateCandidateDto } from '../api/dto/create-candidate.dto.js';
import type { UpdateCandidateDto } from '../api/dto/update-candidate.dto.js';
import { assertCanApply } from '../domain/application.rules.js';
import { assertCvNameFollowsFile, CV_TYPES } from '../domain/candidate-cv.js';
import { assertNotRemoved } from '../domain/candidate-retention.js';
import { applyCandidateEdit, checkCandidateInput, duplicateKeys, normaliseTags } from '../domain/candidate.rules.js';
import { canSeeSalary, type HiringScope, type JobParties } from '../domain/job-scope.js';
import { ApplicationsRepository } from '../infrastructure/applications.repository.js';
import {
  CandidatesRepository,
  cvNotFound,
  type CandidateDetailRecord,
} from '../infrastructure/candidates.repository.js';
import { hasFullHiringAccess, hiringScopeOf } from './hiring-access.js';

/* Use cases for candidates (spec docs/modules/hiring.md, step 3). No HTTP and no Prisma here. Full hiring access sees
   every candidate; anyone else only candidates on their own jobs, and only those applications (BR-HIR-022) — another
   candidate is a 404. Salary only for full access or the hiring manager / recruiter of one of the candidate's jobs
   (spec §6, frontend canSeeSalary). */
@Injectable()
export class CandidatesService {
  constructor(
    private readonly candidates: CandidatesRepository,
    private readonly applications: ApplicationsRepository,
    private readonly files: ModuleFilesService,
  ) {}

  async list(query: ListCandidatesQuery, user: AuthUser): Promise<CandidateListResponse> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;
    const { items, total } = await this.candidates.list(
      hiringScopeOf(user),
      {
        q: query.q?.trim() || undefined,
        jobId: query.jobId,
        stage: query.stage,
        exit: query.exit,
        source: query.source,
        tag: query.tag?.trim() || undefined,
        locationId: query.locationId,
      },
      page,
      pageSize,
    );
    return { items: items.map(CandidateResponse.from), total, page, pageSize };
  }

  async summary(query: CandidateSummaryQuery, user: AuthUser): Promise<CandidateSummaryResponse> {
    const c = await this.candidates.summary(hiringScopeOf(user), query.locationId);
    return { total: c.total, inPipeline: c.inPipeline, hired: c.hired, rejected: c.rejected };
  }

  async get(id: string, user: AuthUser): Promise<CandidateDetailResponse> {
    return this.detail(await this.found(id, user), user);
  }

  /** BR-HIR-007: the form's "already in the system" warning — only candidates the caller may see, so the check
      never reveals who else is on file (BR-HIR-022). */
  async duplicates(query: DuplicatesQuery, user: AuthUser): Promise<DuplicateCandidateResponse[]> {
    const scope = hiringScopeOf(user);
    const rows = await this.candidates.duplicates(duplicateKeys(query.email ?? '', query.phone ?? ''));
    const visible = await Promise.all(rows.map((r) => this.candidates.isVisible(r.id, scope)));
    return rows.filter((_, i) => visible[i]).map((r) => ({ id: r.id, name: r.name, email: r.email, phone: r.phone }));
  }

  /** BR-HIR-007 (+ BR-HIR-008 when a job is given): add a candidate, optionally straight onto an open job. */
  async create(dto: CreateCandidateDto, user: AuthUser): Promise<CandidateDetailResponse> {
    const scope = hiringScopeOf(user);
    // Without full access a candidate goes straight onto one of the caller's jobs — otherwise they could not see them.
    if (!scope.all && !dto.jobId) {
      throw new AppError('candidate.job_required', 'Choose one of your open jobs for this candidate');
    }
    const job = dto.jobId ? await this.applications.job(dto.jobId, scope) : null;
    if (dto.jobId && !job) throw notFound('job');
    if (job) assertCanApply(job, false);

    const salaryGiven = dto.currentSalary !== undefined || dto.expectedSalary !== undefined;
    if (salaryGiven && !canSeeSalary(scope, job ? [partiesOf(job)] : [])) {
      throw forbidden('candidate.salary_not_allowed', 'You cannot enter salary for this candidate');
    }

    let location: { id: string; currency: string };
    if (job) {
      location = { id: job.requisition.locationId, currency: job.requisition.location.currency };
    } else {
      if (!dto.locationId) throw new AppError('candidate.location_required', 'Choose a job or a location');
      const found = await this.candidates.location(dto.locationId);
      if (!found) throw new AppError('candidate.unknown_location', `Unknown location "${dto.locationId}"`);
      location = found;
    }

    const checked = checkCandidateInput({
      name: dto.name,
      email: dto.email,
      phone: dto.phone,
      source: dto.source,
      referrerId: dto.referrerId ?? null,
      agency: dto.agency ?? null,
      consent: dto.consent,
      tags: dto.tags ?? [],
    });
    if (checked.referrerId && !(await this.candidates.isActiveEmployee(checked.referrerId))) {
      throw new AppError('candidate.invalid_referrer', 'The referrer must be an active employee');
    }
    await this.assertNoDuplicate(checked.email, checked.phone, scope);

    const created = await this.candidates.create(
      {
        ...checked,
        locationId: location.id,
        currentCity: dto.currentCity?.trim() ?? '',
        currentCompany: dto.currentCompany?.trim() ?? '',
        currentTitle: dto.currentTitle?.trim() ?? '',
        experienceYears: dto.experienceYears,
        noticeDays: dto.noticeDays ?? 0,
        currentSalary: dto.currentSalary ?? null,
        expectedSalary: dto.expectedSalary ?? null,
        currency: location.currency,
        visaStatus: dto.visaStatus?.trim() ?? '',
        source: dto.source,
        cvName: dto.cvName ?? null,
        links: dto.links?.trim() ?? '',
      },
      dto.note?.trim() || null,
      job?.id ?? null,
      actorOf(user),
      scope,
    );
    return CandidateDetailResponse.fromDetail(created, viewerOf(user, created));
  }

  /** BR-HIR-047 (Q17): correct a candidate — the add form's fields except location, consent and tags — with the same
      rules as adding; salary only with salary access; the duplicate check skips the candidate themselves. */
  async update(id: string, dto: UpdateCandidateDto, user: AuthUser): Promise<CandidateDetailResponse> {
    const before = await this.writable(id, user);
    if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt)) {
      throw conflict('candidate.changed', 'This candidate was changed by someone else. Reload and try again.');
    }
    const scope = hiringScopeOf(user);
    const salaryGiven = dto.currentSalary !== undefined || dto.expectedSalary !== undefined;
    if (salaryGiven && !viewerOf(user, before).canSeeSalary) {
      throw forbidden('candidate.salary_not_allowed', 'You cannot enter salary for this candidate');
    }
    const { updatedAt: _version, ...edit } = dto;
    const { after, changed, phoneKey } = applyCandidateEdit(
      {
        name: before.name,
        email: before.email,
        phone: before.phone,
        currentCity: before.currentCity,
        currentCompany: before.currentCompany,
        currentTitle: before.currentTitle,
        experienceYears: Number(before.experienceYears),
        noticeDays: before.noticeDays,
        currentSalary: before.currentSalary?.toFixed(2) ?? null,
        expectedSalary: before.expectedSalary?.toFixed(2) ?? null,
        visaStatus: before.visaStatus,
        source: before.source,
        referrerId: before.referrer?.id ?? null,
        agency: before.agency,
        cvName: before.cvName,
        links: before.links,
      },
      edit,
    );
    if (!changed.length) return this.detail(before, user);
    assertCvNameFollowsFile(before.cvFile !== null, changed.includes('cvName'));
    if (changed.includes('referrerId') && after.referrerId) {
      if (!(await this.candidates.isActiveEmployee(after.referrerId))) {
        throw new AppError('candidate.invalid_referrer', 'The referrer must be an active employee');
      }
    }
    if (changed.includes('email') || changed.includes('phone')) {
      await this.assertNoDuplicate(after.email, after.phone, scope, before.id);
    }
    const saved = await this.candidates.update(before, { ...after, phoneKey }, changed, actorOf(user), scope);
    return this.detail(saved, user);
  }

  /** The detail response; showing salary is a salary view (security.md §7), audited as on `get`. */
  private async detail(c: CandidateDetailRecord, user: AuthUser): Promise<CandidateDetailResponse> {
    const viewer = viewerOf(user, c);
    if (viewer.canSeeSalary && (c.currentSalary || c.expectedSalary)) {
      await this.candidates.recordSalaryView(c.id, actorOf(user));
    }
    return CandidateDetailResponse.fromDetail(c, viewer);
  }

  /** BR-HIR-007: 409 candidate.duplicate for the same email or phone — naming the other candidate only when the caller
      may see them (BR-HIR-022). `exceptId`: the candidate being corrected. */
  private async assertNoDuplicate(email: string, phone: string, scope: HiringScope, exceptId?: string) {
    const [dup] = (await this.candidates.duplicates(duplicateKeys(email, phone))).filter((d) => d.id !== exceptId);
    if (dup && !(await this.candidates.isVisible(dup.id, scope))) {
      // Someone the caller may not see: say so without naming or pointing at them (BR-HIR-022).
      throw new AppError(
        'candidate.duplicate',
        'Someone with this email or phone number is already in the system. Ask HR or the Talent Acquisition team ' +
          'to add them to your job.',
        409,
      );
    }
    if (dup) {
      throw new AppError(
        'candidate.duplicate',
        `${dup.name} is already in the system with the same email or phone number`,
        409,
        { candidateId: dup.id },
      );
    }
  }

  /** BR-HIR-008: add an existing candidate to an open job. */
  async apply(candidateId: string, dto: ApplyToJobDto, user: AuthUser): Promise<ApplicationDetailResponse> {
    await this.writable(candidateId, user);
    const job = await this.applications.job(dto.jobId, hiringScopeOf(user));
    if (!job) throw notFound('job');
    assertCanApply(job, await this.applications.exists(candidateId, job.id));
    const created = await this.applications.create(candidateId, job.id, actorOf(user));
    return ApplicationDetailResponse.fromDetail(created, {
      canEdit: canEdit(user),
      seesInterviews: hasPermission(user.permissions, PERMISSIONS.hiring.interviews),
    });
  }

  async setTags(id: string, dto: CandidateTagsDto, user: AuthUser): Promise<CandidateDetailResponse> {
    const before = await this.writable(id, user);
    const tags = normaliseTags(dto.tags);
    if (tags.join('\n') === before.tags.join('\n'))
      return CandidateDetailResponse.fromDetail(before, viewerOf(user, before));
    const saved = await this.candidates.setTags(before, tags, actorOf(user), hiringScopeOf(user));
    return CandidateDetailResponse.fromDetail(saved, viewerOf(user, saved));
  }

  async addNote(id: string, dto: CandidateNoteDto, user: AuthUser): Promise<CandidateDetailResponse> {
    await this.writable(id, user);
    const text = dto.text.trim();
    if (!text) throw new AppError('candidate.note_required', 'Write a note');
    const saved = await this.candidates.addNote(id, text, actorOf(user), hiringScopeOf(user));
    return CandidateDetailResponse.fromDetail(saved, viewerOf(user, saved));
  }

  /** BR-HIR-053: upload a CV, replacing the current one (whose file is deleted). PDF or DOCX, checked by content.
      The bytes go to the store first; if the database step fails they are deleted again. */
  async uploadCv(
    id: string,
    upload: MultipartUpload | undefined,
    user: AuthUser,
    ip?: string,
  ): Promise<CandidateDetailResponse> {
    await this.writable(id, user);
    const checked = checkUpload(upload, CV_TYPES);
    const actor = actorOf(user);
    const pending = await this.files.put(checked);
    let saved: CandidateDetailRecord;
    try {
      saved = await this.candidates.setCv(
        id,
        hiringScopeOf(user),
        (tx) =>
          this.files.record(
            tx,
            pending,
            { purpose: 'CANDIDATE_CV', ownerEmployeeId: null, uploadedById: user.employeeId },
            { actor, ip },
          ),
        (tx, file) => this.files.remove(tx, file, { actor, ip }),
        actor,
      );
    } catch (error) {
      await this.files.abandon(pending);
      throw error;
    }
    return this.detail(saved, user);
  }

  /** BR-HIR-053: the CV's bytes, for anyone who may see the candidate (audited as a download). */
  async downloadCv(id: string, user: AuthUser, ip?: string): Promise<{ file: StoredFile; bytes: Buffer }> {
    const c = await this.candidates.cvOf(id, hiringScopeOf(user));
    if (!c) throw notFound('candidate');
    if (!c.cvFile) throw cvNotFound();
    return { file: c.cvFile, bytes: await this.files.read(c.cvFile, { actor: actorOf(user), ip }) };
  }

  /** BR-HIR-053: removes the CV and deletes its file. */
  async removeCv(id: string, user: AuthUser, ip?: string): Promise<CandidateDetailResponse> {
    await this.writable(id, user);
    const actor = actorOf(user);
    const saved = await this.candidates.clearCv(
      id,
      hiringScopeOf(user),
      (tx, file) => this.files.remove(tx, file, { actor, ip }),
      actor,
    );
    return this.detail(saved, user);
  }

  private async found(id: string, user: AuthUser): Promise<CandidateDetailRecord> {
    const c = await this.candidates.findVisible(id, hiringScopeOf(user));
    if (!c) throw notFound('candidate');
    return c;
  }

  /** A candidate the caller may change: visible, and not removed (Q10, 409 candidate.removed). */
  private async writable(id: string, user: AuthUser): Promise<CandidateDetailRecord> {
    const c = await this.found(id, user);
    assertNotRemoved(c.removedAt);
    return c;
  }
}

const partiesOf = (job: { recruiterId: string | null; requisition: { hiringManagerId: string } }): JobParties => ({
  hiringManagerId: job.requisition.hiringManagerId,
  recruiterId: job.recruiterId,
});

const canEdit = (user: AuthUser) => hasPermission(user.permissions, PERMISSIONS.hiring.candidates, 'edit');

const viewerOf = (user: AuthUser, c: CandidateDetailRecord) => {
  const scope: HiringScope = hiringScopeOf(user);
  const live = c.removedAt === null;
  return {
    canEdit: live && canEdit(user),
    canAddApplication: live && hasPermission(user.permissions, PERMISSIONS.hiring.candidates, 'add'),
    canSeeSalary: canSeeSalary(
      scope,
      c.applications.map((a) => partiesOf(a.job)),
    ),
    canRemoveData:
      live && hasFullHiringAccess(user) && hasPermission(user.permissions, PERMISSIONS.hiring.candidates, 'delete'),
  };
};
