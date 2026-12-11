import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { notFound } from '../../../shared/errors/app-error.js';
import type { ExitApplicationDto, MoveApplicationDto } from '../api/dto/application-actions.dto.js';
import {
  ApplicationDetailResponse,
  ApplicationListResponse,
  ApplicationResponse,
} from '../api/dto/application.response.js';
import type { ListApplicationsQuery } from '../api/dto/candidate-queries.js';
import {
  exitApplication,
  moveStage,
  reopenApplication,
  type PipelineChange,
  type PipelineState,
} from '../domain/application.rules.js';
import { assertNotRemoved } from '../domain/candidate-retention.js';
import { stageMailKey } from '../domain/mail-templates.js';
import { ApplicationsRepository, type ApplicationDetailRecord } from '../infrastructure/applications.repository.js';
import { hiringScopeOf } from './hiring-access.js';
import { MailOutboxService } from './mail-outbox.service.js';

/* Use cases for the pipeline (spec docs/modules/hiring.md, step 3, BR-HIR-009). No HTTP and no Prisma here.
   Full hiring access sees every application; anyone else only those on their own jobs (BR-HIR-022) — another is a
   404. Moving needs Candidates → Edit (checked by the route). Step 8c: a move to a later stage or a rejection asks for
   its stage email after the change has committed (BR-HIR-043); the response carries it as `mail`. */
@Injectable()
export class ApplicationsService {
  constructor(
    private readonly applications: ApplicationsRepository,
    private readonly mail: MailOutboxService,
  ) {}

  /** A job's pipeline, for the board and the list. */
  async forJob(jobId: string, query: ListApplicationsQuery, user: AuthUser): Promise<ApplicationListResponse> {
    if (!(await this.applications.job(jobId, hiringScopeOf(user)))) throw notFound('job');
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;
    const { items, total } = await this.applications.forJob(
      jobId,
      {
        stage: query.stage,
        exit: query.exit,
        q: query.q?.trim() || undefined,
        source: query.source,
        tag: query.tag?.trim() || undefined,
        appliedWithinDays: query.appliedWithinDays,
        inStageForDays: query.inStageForDays,
        sort: query.sort ?? 'applied',
        dir: query.dir ?? 'desc',
      },
      page,
      pageSize,
    );
    const viewer = viewerOf(user);
    return { items: items.map((a) => ApplicationResponse.fromRow(a, viewer)), total, page, pageSize };
  }

  async get(id: string, user: AuthUser): Promise<ApplicationDetailResponse> {
    return ApplicationDetailResponse.fromDetail(await this.found(id, user), viewerOf(user));
  }

  async move(id: string, dto: MoveApplicationDto, user: AuthUser): Promise<ApplicationDetailResponse> {
    const before = await this.found(id, user);
    return this.apply(
      before,
      moveStage(await this.stateOf(before), dto.stage, dto.note ?? null),
      'application.moved',
      user,
    );
  }

  async exit(id: string, dto: ExitApplicationDto, user: AuthUser): Promise<ApplicationDetailResponse> {
    const before = await this.found(id, user);
    const change = exitApplication(await this.stateOf(before), dto.exit, dto.reason ?? null, dto.note ?? null);
    return this.apply(before, change, 'application.exited', user);
  }

  async reopen(id: string, user: AuthUser): Promise<ApplicationDetailResponse> {
    const before = await this.found(id, user);
    // Q10: a removed candidate's applications stay ended.
    assertNotRemoved(before.candidate.removedAt);
    return this.apply(before, reopenApplication(await this.stateOf(before)), 'application.reopened', user);
  }

  /* ---------------------------------------------------------------- helpers */

  private async apply(
    before: ApplicationDetailRecord,
    change: PipelineChange | null,
    action: string,
    user: AuthUser,
  ): Promise<ApplicationDetailResponse> {
    if (!change) return ApplicationDetailResponse.fromDetail(before, viewerOf(user));
    const saved = await this.applications.change(before, change, action, actorOf(user));
    const key = stageMailKey(before, change);
    const mail = key ? await this.mail.forEvent({ key, applicationId: saved.id, actor: actorOf(user) }) : null;
    return { ...ApplicationDetailResponse.fromDetail(saved, viewerOf(user)), mail };
  }

  private async stateOf(a: ApplicationDetailRecord): Promise<PipelineState> {
    return {
      stage: a.stage,
      exit: a.exit,
      exitFrom: a.exitFrom,
      jobStatus: a.job.status,
      offerSent: await this.applications.offerSent(a.id),
    };
  }

  private async found(id: string, user: AuthUser): Promise<ApplicationDetailRecord> {
    const a = await this.applications.findVisible(id, hiringScopeOf(user));
    if (!a) throw notFound('application');
    return a;
  }
}

const viewerOf = (user: AuthUser) => ({
  canEdit: hasPermission(user.permissions, PERMISSIONS.hiring.candidates, 'edit'),
  seesInterviews: hasPermission(user.permissions, PERMISSIONS.hiring.interviews),
});
