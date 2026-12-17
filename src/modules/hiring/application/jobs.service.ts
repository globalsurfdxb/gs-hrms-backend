import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { AppError, conflict, forbidden, notFound } from '../../../shared/errors/app-error.js';
import { dateOfDay, dayOf, todayIn } from '../../../shared/time/calendar-day.js';
import type { ChangeRecruiterDto } from '../api/dto/change-recruiter.dto.js';
import type { CreateJobDto } from '../api/dto/create-job.dto.js';
import type { UpdateJobDto } from '../api/dto/update-job.dto.js';
import {
  JobDetailResponse,
  JobListResponse,
  JobResponse,
  RecruiterOptionResponse,
  RecruiterPoolResponse,
} from '../api/dto/job.response.js';
import { person } from '../api/dto/common.response.js';
import type { ListJobsQuery } from '../api/dto/list-jobs.query.js';
import {
  applyJobEdit,
  assertCanCreateJob,
  assertClosingDateAhead,
  checkJobInput,
  jobHistory,
  jobStatusAfter,
  type JobAction,
  type JobEditable,
} from '../domain/job.rules.js';
import { ALL_FEEDBACK_ROUNDS, checkJobFeedback, type FeedbackRound } from '../domain/candidate-feedback-form.js';
import { canChooseRecruiter, canRecruit, handsOver, type RecruiterActor } from '../domain/recruiter.rules.js';
import { CandidateFeedbackFormsRepository } from '../infrastructure/candidate-feedback-forms.repository.js';
import { JobsRepository } from '../infrastructure/jobs.repository.js';
import { assertFullHiringAccess, hasFullHiringAccess, hiringScopeOf } from './hiring-access.js';

/* Use cases for jobs (spec docs/modules/hiring.md, step 2). Every route needs a Jobs permission. Full hiring access
   sees every job and runs it (create, status, recruiter); anyone else sees their own jobs only (BR-HIR-022) — another
   job is a 404. */
@Injectable()
export class JobsService {
  constructor(
    private readonly jobs: JobsRepository,
    private readonly feedbackForms: CandidateFeedbackFormsRepository,
  ) {}

  async list(query: ListJobsQuery, user: AuthUser): Promise<JobListResponse> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;
    const { items, total } = await this.jobs.list(
      hiringScopeOf(user),
      {
        status: query.status,
        locationId: query.locationId,
        recruiterId: query.recruiterId,
        awaitingRecruiter: query.awaitingRecruiter,
      },
      page,
      pageSize,
    );
    const viewer = await this.viewerOf(user);
    return { items: items.map((j) => JobResponse.from(j, viewer)), total, page, pageSize };
  }

  async get(id: string, user: AuthUser): Promise<JobDetailResponse> {
    return JobDetailResponse.fromDetail(await this.found(id, user), await this.viewerOf(user));
  }

  /** Active employees for the panel and recruiter pickers (name, code, designation only). */
  async people(): Promise<RecruiterOptionResponse[]> {
    return (await this.jobs.activePeople()).map((e) => ({ ...person(e), designation: e.designation?.title ?? null }));
  }

  /** BR-HIR-021: who a new job goes to, and who can be chosen to run it — for the job form and the recruiter
      drawer. With no TA Manager the pool is empty and any active employee may be chosen. */
  async recruiters(user: AuthUser): Promise<RecruiterPoolResponse> {
    const [taManager, pool, actor] = await Promise.all([
      this.jobs.talentManager(),
      this.jobs.recruiterPool(),
      this.actorOf(user),
    ]);
    return RecruiterPoolResponse.from(taManager, taManager ? pool : [], handsOver(actor, taManager));
  }

  /** BR-HIR-005: open a job from an approved requisition. */
  async create(requisitionId: string, dto: CreateJobDto, user: AuthUser): Promise<JobDetailResponse> {
    assertFullHiringAccess(user);
    const req = await this.jobs.requisition(requisitionId);
    if (!req) throw notFound('requisition');
    assertCanCreateJob({ status: req.status, hasJob: !!req.job });

    const designationId = dto.designationId ?? req.designationId;
    if (dto.designationId) {
      const d = await this.jobs.designation(dto.designationId);
      if (d?.departmentId !== req.departmentId) {
        throw new AppError(
          'job.designation_mismatch',
          "The designation does not belong to the requisition's department",
        );
      }
    }
    const input = checkJobInput({
      description: dto.description,
      skills: dto.skills,
      expMin: dto.expMin,
      expMax: dto.expMax,
      panelIds: dto.panelIds,
    });
    const active = await this.jobs.activeEmployees(input.panelIds);
    if (input.panelIds.some((p) => !active.has(p))) {
      throw new AppError('job.invalid_panel', 'Every interviewer must be an active employee');
    }

    // BR-HIR-021: with a TA Manager in place the job goes to them to choose the recruiter, unless they (or a Super
    // Admin) are creating it.
    const taManager = await this.jobs.talentManager();
    const handOver = handsOver(await this.actorOf(user), taManager);
    if (handOver && dto.recruiterId) {
      throw new AppError(
        'job.recruiter_chosen_by_ta',
        `${taManager!.fullName} (Talent Acquisition Manager) chooses the recruiter for this job — leave it empty`,
      );
    }
    if (!handOver && !dto.recruiterId) throw new AppError('job.recruiter_required', 'Choose a recruiter');
    if (dto.recruiterId) await this.recruiter(dto.recruiterId, !!taManager);

    // BR-HIR-059: left out = the default form (none without a default); null = no candidate feedback.
    const formId =
      dto.candidateFeedbackFormId === undefined
        ? ((await this.feedbackForms.defaultForm())?.id ?? null)
        : dto.candidateFeedbackFormId;
    const feedback = await this.feedback(formId, dto.candidateFeedbackRounds ?? ALL_FEEDBACK_ROUNDS, true);

    const status = dto.publish ? 'OPEN' : 'DRAFT';
    const job = await this.jobs.create(
      {
        requisitionId,
        designationId,
        description: input.description,
        skills: input.skills,
        expMin: input.expMin,
        expMax: input.expMax,
        qualifications: dto.qualifications?.trim() ?? '',
        referralEligible: dto.referralEligible ?? true,
        // D3: a new job is on the careers page unless HR turns it off; it shows only while OPEN.
        listed: dto.listed ?? true,
        closingDate: dateOfDay(dto.closingDate),
        // BR-HIR-073: a job handed over has its TA Manager as the recruiter until they choose another.
        recruiterId: handOver ? taManager!.id : dto.recruiterId!,
        taManagerId: taManager?.id ?? null,
        status,
        candidateFeedbackFormId: feedback.formId,
        candidateFeedbackRounds: feedback.rounds,
      },
      input.panelIds,
      [jobHistory.created(req.code, status), ...(handOver ? [jobHistory.handedOver(taManager!.fullName)] : [])],
      actorOf(user),
      handOver,
    );
    // The TA Manager is told once core/notifications exists (frontend: "JOB-x needs a recruiter").
    return JobDetailResponse.fromDetail(job, await this.viewerOf(user));
  }

  /** BR-HIR-048 (Q14): change a job's details — full hiring access, as creating it. */
  async update(id: string, dto: UpdateJobDto, user: AuthUser): Promise<JobDetailResponse> {
    const before = await this.found(id, user);
    assertFullHiringAccess(user);
    if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt)) {
      throw conflict('job.changed', 'This job was changed by someone else. Reload it and try again.');
    }
    const was: JobEditable = {
      designationId: before.designation?.id ?? null,
      description: before.description,
      skills: before.skills,
      expMin: before.expMin,
      expMax: before.expMax,
      qualifications: before.qualifications,
      panelIds: before.panel.map((p) => p.employee.id),
      referralEligible: before.referralEligible,
      listed: before.listed,
      closingDate: before.closingDate.toISOString().slice(0, 10),
      candidateFeedbackFormId: before.candidateFeedbackForm?.id ?? null,
      candidateFeedbackRounds: before.candidateFeedbackRounds,
    };
    const { updatedAt: _version, ...edit } = dto;
    const { after, changed, history } = applyJobEdit(before, was, edit);
    if (!changed.length) return JobDetailResponse.fromDetail(before, await this.viewerOf(user));

    if (changed.includes('designationId') && after.designationId) {
      const d = await this.jobs.designation(after.designationId);
      if (d?.departmentId !== before.requisition.department.id) {
        throw new AppError(
          'job.designation_mismatch',
          "The designation does not belong to the requisition's department",
        );
      }
    }
    if (changed.includes('candidateFeedbackFormId') || changed.includes('candidateFeedbackRounds')) {
      await this.feedback(
        after.candidateFeedbackFormId,
        after.candidateFeedbackRounds,
        changed.includes('candidateFeedbackFormId'),
      );
    }
    const added = after.panelIds.filter((p) => !was.panelIds.includes(p));
    if (added.length) {
      const active = await this.jobs.activeEmployees(added);
      if (added.some((p) => !active.has(p))) {
        throw new AppError('job.invalid_panel', 'Every interviewer must be an active employee');
      }
    }
    const pick = (v: JobEditable) => Object.fromEntries(changed.map((k) => [k, v[k]])) as Prisma.InputJsonObject;
    const { panelIds, closingDate, ...columns } = after;
    const job = await this.jobs.change(
      before,
      { ...columns, closingDate: dateOfDay(closingDate) },
      history,
      { action: 'job.updated', before: pick(was), after: pick(after) },
      actorOf(user),
      changed.includes('panelIds') ? panelIds : undefined,
    );
    return JobDetailResponse.fromDetail(job, await this.viewerOf(user));
  }

  /** BR-HIR-006: open, hold, resume, close or reopen. */
  async changeStatus(
    id: string,
    action: JobAction,
    user: AuthUser,
    newClosingDate?: string,
  ): Promise<JobDetailResponse> {
    const before = await this.found(id, user);
    assertFullHiringAccess(user);
    const { status, verb } = jobStatusAfter(action, {
      status: before.status,
      filled: before.filled,
      positions: before.requisition.positions,
    });
    // BR-HIR-051: never open into a passed closing date; reopen may bring a new one.
    const was = dayOf(before.closingDate);
    const closingDay = action === 'reopen' && newClosingDate ? newClosingDate : was;
    assertClosingDateAhead(action, closingDay, todayIn(before.requisition.location.timezone));
    const moved = closingDay !== was;
    const job = await this.jobs.change(
      before,
      moved ? { status, closingDate: dateOfDay(closingDay) } : { status },
      moved ? jobHistory.reopenedUntil(closingDay) : jobHistory.status(before.status, status),
      {
        action: `job.${verb}`,
        before: moved ? { status: before.status, closingDate: was } : { status: before.status },
        after: moved ? { status, closingDate: closingDay } : { status },
      },
      actorOf(user),
    );
    return JobDetailResponse.fromDetail(job, await this.viewerOf(user));
  }

  /** BR-HIR-021: choose or change the recruiter — Super Admin, a TA Manager, or (on a job with no TA Manager) full
      hiring access. With a TA Manager in place the recruiter comes from the Talent Acquisition team. */
  async changeRecruiter(id: string, dto: ChangeRecruiterDto, user: AuthUser): Promise<JobDetailResponse> {
    const before = await this.found(id, user);
    const viewer = await this.viewerOf(user);
    if (!viewer.canChooseRecruiter(before)) {
      throw forbidden('job.recruiter_not_allowed', 'Only the Talent Acquisition Manager can choose the recruiter');
    }
    if (before.recruiter?.id === dto.recruiterId) return JobDetailResponse.fromDetail(before, viewer);
    const next = await this.recruiter(dto.recruiterId, !!(await this.jobs.talentManager()));
    // The new recruiter is told once core/notifications exists (frontend: "You are now the recruiter for JOB-x").
    const job = await this.jobs.change(
      before,
      { recruiterId: next.id },
      jobHistory.recruiter(before.recruiter?.fullName ?? null, next.fullName),
      {
        action: before.recruiter ? 'job.recruiter_changed' : 'job.recruiter_chosen',
        before: { recruiterId: before.recruiter?.id ?? null },
        after: { recruiterId: next.id },
      },
      actorOf(user),
    );
    return JobDetailResponse.fromDetail(job, viewer);
  }

  /** BR-HIR-059: the job’s candidate feedback form and rounds, checked against the form as stored. */
  private async feedback(formId: string | null, rounds: readonly FeedbackRound[], formChanged: boolean) {
    const form = formId ? await this.feedbackForms.head(formId) : null;
    return checkJobFeedback({ formId, rounds, form, formChanged });
  }

  private async found(id: string, user: AuthUser) {
    const job = await this.jobs.findVisible(id, hiringScopeOf(user));
    if (!job) throw notFound('job');
    return job;
  }

  /** An active employee who may run a job: from the Talent Acquisition team once there is one. */
  private async recruiter(id: string, teamExists: boolean) {
    const e = await this.jobs.activeEmployee(id);
    if (!e) throw new AppError('job.invalid_recruiter', 'The recruiter must be an active employee');
    if (!canRecruit(e.designation?.title ?? null, teamExists)) {
      throw new AppError('job.invalid_recruiter', 'Choose the recruiter from the Talent Acquisition team');
    }
    return e;
  }

  private async actorOf(user: AuthUser): Promise<RecruiterActor> {
    return {
      employeeId: user.employeeId,
      roleName: user.roleName,
      designation: await this.jobs.designationOf(user.employeeId),
    };
  }

  /** Status actions are offered to full access only (frontend `canManage`); the recruiter choice per BR-HIR-021. */
  private async viewerOf(user: AuthUser) {
    const actor = await this.actorOf(user);
    const canEdit = hasPermission(user.permissions, PERMISSIONS.hiring.jobs, 'edit');
    const full = hasFullHiringAccess(user);
    return {
      canEdit: full && canEdit,
      canChooseRecruiter: (j: { taManager: { id: string } | null }) =>
        canEdit && canChooseRecruiter(actor, { taManagerId: j.taManager?.id ?? null }, full),
    };
  }
}
