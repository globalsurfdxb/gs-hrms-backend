import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { toCsv } from '../../../shared/security/csv.js';
import { forbidden } from '../../../shared/errors/app-error.js';
import type { DashboardQuery, HiringReportQuery } from '../api/dto/hiring-reports.dto.js';
import type {
  DashboardOfferRowResponse,
  DashboardResponse,
  HiringReportResponse,
  ReportJobResponse,
} from '../api/dto/hiring-reports.response.js';
import { person } from '../api/dto/common.response.js';
import {
  activeCandidates,
  funnel,
  hiringReport,
  offerFigures,
  openJobs,
  openPositions,
  reportCsvRows,
  waitingForInterview,
  type ApplicationFact,
  type JobFact,
  type OfferFact,
  type ReportStage,
} from '../domain/hiring-reports.js';
import { HiringReportsRepository } from '../infrastructure/hiring-reports.repository.js';
import { hasFullHiringAccess, hiringScopeOf } from './hiring-access.js';
import { InterviewsService } from './interviews.service.js';
import { RequisitionsService } from './requisitions.service.js';

/* Hiring dashboard and reports (step 9a, BR-HIR-044…046, decided 2026-12-04 D1–D4). Read-only.
   - Dashboard (D1): anyone with a hiring permission. Each section needs the permission of the page it summarises —
     approvals: Requisitions; jobs: Jobs; pipeline: Candidates; interviews: Interviews; offers: Offers — and is null
     without it. Every figure is over the caller's own jobs unless they have full hiring access (BR-HIR-022).
   - Reports (D2): Hiring reports permission AND full hiring access (the frontend opens the page to full access only).
   - All time (D4), one location or all. */

const UPCOMING = 5;
const WAITING = 6;
const ACTIVITY = 6;
const APPROVALS = 10;

@Injectable()
export class HiringReportsService {
  constructor(
    private readonly reports: HiringReportsRepository,
    private readonly requisitions: RequisitionsService,
    private readonly interviews: InterviewsService,
  ) {}

  async dashboard(q: DashboardQuery, user: AuthUser, now = new Date()): Promise<DashboardResponse> {
    const can = (feature: string) => hasPermission(user.permissions, feature);
    const see = {
      approvals: can(PERMISSIONS.hiring.requisitions),
      jobs: can(PERMISSIONS.hiring.jobs),
      pipeline: can(PERMISSIONS.hiring.candidates),
      interviews: can(PERMISSIONS.hiring.interviews),
      offers: can(PERMISSIONS.hiring.offers),
    };
    if (!Object.values(see).some(Boolean)) {
      throw forbidden('hiring.no_access', 'You have no access to Hiring');
    }
    const scope = hiringScopeOf(user);
    const locationId = q.locationId;
    const needFacts = see.jobs || see.pipeline || see.offers;
    const [jobs, apps] = needFacts
      ? await Promise.all([this.reports.jobs(scope, locationId), this.reports.applications(scope, locationId)])
      : [[], []];

    return {
      approvals: see.approvals ? await this.approvals(locationId, user) : null,
      jobs: see.jobs ? jobsSection(jobs, apps) : null,
      pipeline: see.pipeline ? await this.pipeline(apps, jobs, locationId, user) : null,
      interviews: see.interviews ? await this.upcoming(locationId, user, now) : null,
      offers: see.offers ? offersSection(jobs, apps, now) : null,
    };
  }

  async report(q: HiringReportQuery, user: AuthUser, now = new Date()): Promise<HiringReportResponse> {
    const r = await this.figures(q, user, now);
    return {
      recruiters: r.recruiters.map((x) => ({
        recruiter: person(x.recruiter),
        jobs: x.jobs.map(jobRef),
        openJobs: x.openJobs,
        activeCandidates: x.activeCandidates,
        applied: x.applied,
        interviewed: x.interviewed,
        offers: x.offers,
        hired: x.hired,
      })),
      totals: r.totals,
      funnel: r.funnel,
      sources: r.sources,
      rejectionReasons: r.rejectionReasons,
      timeToHire: r.timeToHire,
      ageing: r.ageing.map((a) => ({ job: jobRef(a.job), daysOpen: a.daysOpen, activeCandidates: a.activeCandidates })),
      workload: r.workload.map((w) => ({
        hiringManager: person(w.hiringManager),
        openJobs: w.openJobs,
        activeCandidates: w.activeCandidates,
      })),
    };
  }

  /** The report as CSV (through shared/security/csv.ts — no spreadsheet formulas); every export is audited. */
  async exportCsv(q: HiringReportQuery, user: AuthUser, ip?: string, now = new Date()): Promise<string> {
    const rows = reportCsvRows(await this.figures(q, user, now));
    await this.reports.recordExport(
      actorOf(user),
      { locationId: q.locationId ?? null, recruiterId: q.recruiterId ?? null },
      rows.length,
      ip,
    );
    return toCsv(['Section', 'Item', 'Count', 'Detail'], rows);
  }

  /* ---------------------------------------------------------------- helpers */

  private async figures(q: HiringReportQuery, user: AuthUser, now: Date) {
    if (!hasFullHiringAccess(user)) {
      throw forbidden('hiring.full_access_required', 'Only HR or the Talent Acquisition team can see hiring reports');
    }
    const scope = hiringScopeOf(user);
    const [jobs, apps] = await Promise.all([
      this.reports.jobs(scope, q.locationId),
      this.reports.applications(scope, q.locationId),
    ]);
    return hiringReport(jobs, apps, q.recruiterId ?? null, now);
  }

  private async approvals(locationId: string | undefined, user: AuthUser) {
    const r = await this.requisitions.list({ waitingOnMe: true, locationId, page: 1, pageSize: APPROVALS }, user);
    return { items: r.items, total: r.total };
  }

  private async pipeline(apps: ApplicationFact[], jobs: JobFact[], locationId: string | undefined, user: AuthUser) {
    const title = new Map(jobs.map((j) => [j.id, { id: j.id, code: j.code, title: j.title }]));
    const waiting = waitingForInterview(apps);
    const activity = await this.reports.recentActivity(hiringScopeOf(user), locationId, ACTIVITY);
    return {
      activeCandidates: activeCandidates(apps),
      funnel: funnel(apps),
      waitingForInterviewTotal: waiting.length,
      waitingForInterview: waiting.slice(0, WAITING).map((a) => ({
        applicationId: a.id,
        candidate: { id: a.candidateId, name: a.candidateName },
        job: title.get(a.jobId)!,
        stage: a.stage,
      })),
      activity: activity.map((h) => ({
        id: h.id,
        at: h.at.toISOString(),
        by: h.actorLabel,
        from: h.from ?? '',
        to: h.to,
        applicationId: h.application.id,
        candidate: { id: h.application.candidate.id, name: h.application.candidate.name },
        job: { id: h.application.job.id, code: h.application.job.code, title: h.application.job.requisition.title },
        stage: h.application.stage as ReportStage,
        exit: h.application.exit,
      })),
    };
  }

  private async upcoming(locationId: string | undefined, user: AuthUser, now: Date) {
    const [counts, list] = await Promise.all([
      this.interviews.summary({ locationId }, user, now),
      this.interviews.list({ when: 'upcoming', locationId, page: 1, pageSize: UPCOMING }, user),
    ]);
    return { today: counts.today, thisWeek: counts.thisWeek, upcoming: list.items };
  }
}

const jobRef = (j: JobFact): ReportJobResponse => ({ id: j.id, code: j.code, title: j.title, status: j.status });

function jobsSection(jobs: JobFact[], apps: ApplicationFact[]) {
  const open = openJobs(jobs, apps);
  return {
    openJobs: open.length,
    openPositions: openPositions(jobs),
    items: open.map(({ job, byStage }) => ({
      ...jobRef(job),
      department: job.department,
      positions: job.positions,
      filled: job.filled,
      byStage,
    })),
  };
}

function offersSection(jobs: JobFact[], apps: ApplicationFact[], now: Date) {
  const f = offerFigures(jobs, apps, now);
  const row = (a: ApplicationFact, o: OfferFact, date: Date, daysLeft: number | null): DashboardOfferRowResponse => ({
    offerId: o.id,
    code: o.code,
    applicationId: a.id,
    candidate: { id: a.candidateId, name: a.candidateName },
    date: date.toISOString().slice(0, 10),
    daysLeft,
  });
  return {
    pending: f.pending,
    answered: f.answered,
    accepted: f.accepted,
    acceptanceRate: f.acceptanceRate,
    averageDaysToHire: f.averageDaysToHire,
    expiring: f.expiring.map((e) => row(e.application, e.offer, e.offer.expiryDate, e.daysLeft)),
    readyToOnboard: f.readyToOnboard.map((e) => row(e.application, e.offer, e.offer.joiningDate, null)),
  };
}
