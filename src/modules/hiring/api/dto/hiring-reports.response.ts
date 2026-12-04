import { ApiProperty } from '@nestjs/swagger';
import { STAGE_ORDER, type ReportStage } from '../../domain/hiring-reports.js';
import { CANDIDATE_SOURCES } from '../../domain/candidate.rules.js';
import { PersonRefResponse } from './common.response.js';
import { InterviewResponse } from './interview.response.js';
import { RequisitionResponse } from './requisition.response.js';

/* Hiring dashboard and reports (step 9a). Counts and short lists only — no contact details, salary or offer amounts. */

export class StageCountResponse {
  @ApiProperty({ enum: STAGE_ORDER }) stage: ReportStage;
  @ApiProperty({ example: 12 }) count: number;
}

export class JobRefResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'JOB-0004' }) code: string;
  @ApiProperty({ example: 'Network Engineer' }) title: string;
}

export class ReportJobResponse extends JobRefResponse {
  @ApiProperty({ enum: ['OPEN', 'ON_HOLD', 'CLOSED', 'FILLED'] }) status: string;
}

export class ReportCandidateResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'Priya Nair' }) name: string;
}

/* ------------------------------------------------------------------------------------------------ dashboard */

export class DashboardApprovalsResponse {
  @ApiProperty({ type: [RequisitionResponse], description: 'Requisitions whose current step you decide (at most 10)' })
  items: RequisitionResponse[];
  @ApiProperty({ example: 2 }) total: number;
}

export class DashboardOpenJobResponse extends ReportJobResponse {
  @ApiProperty({ example: 'Cloud & Infra' }) department: string;
  @ApiProperty({ example: 2 }) positions: number;
  @ApiProperty({ example: 0 }) filled: number;
  @ApiProperty({ type: [StageCountResponse], description: 'Candidates in each stage now (closed-out ones left out)' })
  byStage: StageCountResponse[];
}

export class DashboardJobsResponse {
  @ApiProperty({ example: 3 }) openJobs: number;
  @ApiProperty({ example: 5, description: 'Unfilled places on open jobs' }) openPositions: number;
  @ApiProperty({ type: [DashboardOpenJobResponse] }) items: DashboardOpenJobResponse[];
}

export class DashboardWaitingResponse {
  @ApiProperty() applicationId: string;
  @ApiProperty({ type: ReportCandidateResponse }) candidate: ReportCandidateResponse;
  @ApiProperty({ type: JobRefResponse }) job: JobRefResponse;
  @ApiProperty({ enum: STAGE_ORDER }) stage: ReportStage;
}

export class DashboardActivityResponse {
  @ApiProperty() id: string;
  @ApiProperty() at: string;
  @ApiProperty({ example: 'Hana Hussain' }) by: string;
  @ApiProperty({ example: 'SCREENING' }) from: string;
  @ApiProperty({ example: 'TECHNICAL_INTERVIEW', description: 'A stage, or REJECTED / WITHDRAWN / ON_HOLD' })
  to: string;
  @ApiProperty() applicationId: string;
  @ApiProperty({ type: ReportCandidateResponse }) candidate: ReportCandidateResponse;
  @ApiProperty({ type: JobRefResponse }) job: JobRefResponse;
  @ApiProperty({ enum: STAGE_ORDER, description: 'Where the application is now' }) stage: ReportStage;
  @ApiProperty({ nullable: true, enum: ['REJECTED', 'WITHDRAWN', 'ON_HOLD'] }) exit: string | null;
}

export class DashboardPipelineResponse {
  @ApiProperty({ example: 14, description: 'People with an application still in the pipeline' })
  activeCandidates: number;
  @ApiProperty({ type: [StageCountResponse], description: 'Applications that reached each stage (BR-HIR-044)' })
  funnel: StageCountResponse[];
  @ApiProperty({ example: 4 }) waitingForInterviewTotal: number;
  @ApiProperty({
    type: [DashboardWaitingResponse],
    description: 'Past screening with no interview booked, furthest along first (at most 6)',
  })
  waitingForInterview: DashboardWaitingResponse[];
  @ApiProperty({ type: [DashboardActivityResponse], description: 'The 6 latest stage changes' })
  activity: DashboardActivityResponse[];
}

export class DashboardInterviewsResponse {
  @ApiProperty({ example: 1 }) today: number;
  @ApiProperty({ example: 4, description: 'From now to the end of the 7th day, in each location’s time' })
  thisWeek: number;
  @ApiProperty({ type: [InterviewResponse], description: 'The next 5 scheduled interviews' })
  upcoming: InterviewResponse[];
}

export class DashboardOfferRowResponse {
  @ApiProperty() offerId: string;
  @ApiProperty({ example: 'OFF-0003' }) code: string;
  @ApiProperty() applicationId: string;
  @ApiProperty({ type: ReportCandidateResponse }) candidate: ReportCandidateResponse;
  @ApiProperty({ example: '2026-12-06', description: 'Expiry date (expiring) or joining date (ready to onboard)' })
  date: string;
  @ApiProperty({ example: 2, nullable: true, description: 'Days left until expiry; null for ready to onboard' })
  daysLeft: number | null;
}

export class DashboardOffersResponse {
  @ApiProperty({ example: 3, description: 'DRAFT or SENT' }) pending: number;
  @ApiProperty({ example: 8, description: 'Accepted, declined, or sent and past expiry (BR-HIR-044)' })
  answered: number;
  @ApiProperty({ example: 6 }) accepted: number;
  @ApiProperty({ example: 75, nullable: true, description: 'Accepted ÷ answered, whole percent' })
  acceptanceRate: number | null;
  @ApiProperty({ example: 21, nullable: true, description: 'Average days from applying to accepting' })
  averageDaysToHire: number | null;
  @ApiProperty({ type: [DashboardOfferRowResponse], description: 'Sent, 3 days or less left (from yesterday on)' })
  expiring: DashboardOfferRowResponse[];
  @ApiProperty({ type: [DashboardOfferRowResponse], description: 'Accepted, no employee yet (soonest joining first)' })
  readyToOnboard: DashboardOfferRowResponse[];
}

export class DashboardResponse {
  @ApiProperty({
    type: DashboardApprovalsResponse,
    nullable: true,
    description: 'Needs Requisitions → View; null without it',
  })
  approvals: DashboardApprovalsResponse | null;
  @ApiProperty({ type: DashboardJobsResponse, nullable: true, description: 'Needs Jobs → View' })
  jobs: DashboardJobsResponse | null;
  @ApiProperty({ type: DashboardPipelineResponse, nullable: true, description: 'Needs Candidates → View' })
  pipeline: DashboardPipelineResponse | null;
  @ApiProperty({ type: DashboardInterviewsResponse, nullable: true, description: 'Needs Interviews → View' })
  interviews: DashboardInterviewsResponse | null;
  @ApiProperty({ type: DashboardOffersResponse, nullable: true, description: 'Needs Offers → View' })
  offers: DashboardOffersResponse | null;
}

/* ------------------------------------------------------------------------------------------------ reports */

export class ReportRecruiterResponse {
  @ApiProperty({ type: PersonRefResponse }) recruiter: PersonRefResponse;
  @ApiProperty({ type: [ReportJobResponse] }) jobs: ReportJobResponse[];
  @ApiProperty({ example: 2 }) openJobs: number;
  @ApiProperty({ example: 9 }) activeCandidates: number;
  @ApiProperty({ example: 30 }) applied: number;
  @ApiProperty({ example: 11 }) interviewed: number;
  @ApiProperty({ example: 4, description: 'Offers sent or answered (drafts left out)' }) offers: number;
  @ApiProperty({ example: 3 }) hired: number;
}

export class ReportTotalsResponse {
  @ApiProperty({ example: 42 }) applications: number;
  @ApiProperty({ example: 15 }) reachedInterview: number;
  @ApiProperty({ example: 12 }) rejected: number;
  @ApiProperty({ example: 1 }) openOver30Days: number;
}

export class ReportSourceResponse {
  @ApiProperty({ enum: CANDIDATE_SOURCES }) source: string;
  @ApiProperty({ example: 20 }) applied: number;
  @ApiProperty({ example: 8 }) interviewed: number;
  @ApiProperty({ example: 2 }) hired: number;
}

export class ReportReasonResponse {
  @ApiProperty({ example: 'Skills mismatch' }) reason: string;
  @ApiProperty({ example: 5 }) count: number;
}

export class ReportTimeToHireResponse {
  @ApiProperty({ example: 'Cloud & Infra' }) department: string;
  @ApiProperty({ example: 3 }) hires: number;
  @ApiProperty({ example: 24 }) averageDays: number;
}

export class ReportAgeingResponse {
  @ApiProperty({ type: ReportJobResponse }) job: ReportJobResponse;
  @ApiProperty({ example: 41 }) daysOpen: number;
  @ApiProperty({ example: 6 }) activeCandidates: number;
}

export class ReportWorkloadResponse {
  @ApiProperty({ type: PersonRefResponse }) hiringManager: PersonRefResponse;
  @ApiProperty({ example: 2 }) openJobs: number;
  @ApiProperty({ example: 9 }) activeCandidates: number;
}

export class HiringReportResponse {
  @ApiProperty({ type: [ReportRecruiterResponse], description: 'Every recruiter, whatever recruiterId says' })
  recruiters: ReportRecruiterResponse[];
  @ApiProperty({ type: ReportTotalsResponse }) totals: ReportTotalsResponse;
  @ApiProperty({ type: [StageCountResponse] }) funnel: StageCountResponse[];
  @ApiProperty({ type: [ReportSourceResponse], description: 'Sources with at least one application' })
  sources: ReportSourceResponse[];
  @ApiProperty({ type: [ReportReasonResponse], description: 'Most frequent first' })
  rejectionReasons: ReportReasonResponse[];
  @ApiProperty({ type: [ReportTimeToHireResponse] }) timeToHire: ReportTimeToHireResponse[];
  @ApiProperty({ type: [ReportAgeingResponse], description: 'Open and on-hold jobs, longest open first' })
  ageing: ReportAgeingResponse[];
  @ApiProperty({ type: [ReportWorkloadResponse], description: 'Open jobs per hiring manager' })
  workload: ReportWorkloadResponse[];
}
