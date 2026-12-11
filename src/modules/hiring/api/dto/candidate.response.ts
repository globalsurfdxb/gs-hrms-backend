import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CANDIDATE_SOURCES, type CandidateSource } from '../../domain/candidate.rules.js';
import type { CandidateDetailRecord, CandidateRecord } from '../../infrastructure/candidates.repository.js';
import { ApplicationSummaryResponse, StageChangeResponse, stageChange } from './application.response.js';
import { MoneyResponse, PersonRefResponse, person, RefResponse } from './common.response.js';

/* Explicit response shapes for candidates. Never return Prisma records directly. Salary is left out entirely
   (not null, absent) unless the caller may see it (spec §6, Q8); `viewer.canSeeSalary` says which. */

export class CandidateResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'Priya Nair' }) name: string;
  @ApiProperty({ example: 'priya.nair@example.com' }) email: string;
  @ApiProperty({ example: '+971 50 123 4567' }) phone: string;
  @ApiProperty({ type: RefResponse, description: 'id is the location id, e.g. Dubai' }) location: RefResponse;
  @ApiProperty({ example: 'Emirates Networks LLC' }) currentCompany: string;
  @ApiProperty({ example: 'Network Engineer' }) currentTitle: string;
  @ApiProperty({ example: 4.5 }) experienceYears: number;
  @ApiProperty({ enum: CANDIDATE_SOURCES }) source: CandidateSource;
  @ApiProperty({ example: 'TalentHub', nullable: true, description: 'Set when the source is an agency' })
  agency: string | null;
  @ApiProperty({ type: [String], example: ['Shortlisted'] }) tags: string[];
  @ApiProperty({ type: [ApplicationSummaryResponse], description: 'Newest first' })
  applications: ApplicationSummaryResponse[];
  @ApiProperty() createdAt: string;

  static from(this: void, c: CandidateRecord): CandidateResponse {
    return {
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      location: c.location,
      currentCompany: c.currentCompany,
      currentTitle: c.currentTitle,
      experienceYears: c.experienceYears.toNumber(),
      source: c.source,
      agency: c.agency,
      tags: c.tags,
      applications: c.applications.map(ApplicationSummaryResponse.from),
      createdAt: c.createdAt.toISOString(),
    };
  }
}

export class CandidateListResponse {
  @ApiProperty({ type: [CandidateResponse] }) items: CandidateResponse[];
  @ApiProperty({ example: 120 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 50 }) pageSize: number;
}

/** The counts on the Candidates page, over the candidates the caller may list. */
export class CandidateSummaryResponse {
  @ApiProperty({ example: 120, description: 'Candidates' }) total: number;
  @ApiProperty({
    example: 45,
    description: 'Candidates with an application still in the pipeline (not closed out or hired)',
  })
  inPipeline: number;
  @ApiProperty({ example: 6, description: 'Candidates hired (an application at HIRED)' }) hired: number;
  @ApiProperty({ example: 30, description: 'Rejected applications, across all jobs' }) rejected: number;
}

export class CandidateNoteResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'Asked for 45 days notice.' }) text: string;
  @ApiProperty({ type: PersonRefResponse }) by: PersonRefResponse;
  @ApiProperty() at: string;
}

export class CandidateApplicationResponse extends ApplicationSummaryResponse {
  @ApiProperty({ type: [StageChangeResponse], description: 'Oldest first' }) history: StageChangeResponse[];
}

export class CandidateViewerResponse {
  @ApiProperty({ description: 'Tags, notes, pipeline moves (Candidates → Edit)' }) canEdit: boolean;
  @ApiProperty({ description: 'Add to another job (Candidates → Add)' }) canAddApplication: boolean;
  @ApiProperty({ description: 'Salary fields are included' }) canSeeSalary: boolean;
  @ApiProperty({
    description:
      'Q10: "Remove candidate data" may be offered — Candidates → Delete, full hiring access, not removed yet. The ' +
      'server still refuses a hired candidate or one with an application in progress or on hold (409)',
  })
  canRemoveData: boolean;
}

/** The candidate's current CV file (BR-HIR-053): download it from the CV route, never a storage link. */
export class CandidateCvResponse {
  @ApiProperty({ example: 'Priya_Nair_CV.pdf' }) fileName: string;
  @ApiProperty({
    example: 'application/pdf',
    enum: ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  })
  contentType: string;
  @ApiProperty({ example: 182044 }) sizeBytes: number;
  @ApiProperty({ example: '2026-12-10T09:30:00.000Z' }) uploadedAt: string;

  static from(this: void, f: { originalName: string; contentType: string; sizeBytes: number; createdAt: Date }) {
    return {
      fileName: f.originalName,
      contentType: f.contentType,
      sizeBytes: f.sizeBytes,
      uploadedAt: f.createdAt.toISOString(),
    };
  }
}

export class CandidateDetailResponse extends CandidateResponse {
  @ApiProperty({ example: 'Dubai' }) currentCity: string;
  @ApiProperty({ example: 30 }) noticeDays: number;
  @ApiPropertyOptional({ type: MoneyResponse, nullable: true, description: 'Only with salary access' })
  currentSalary?: MoneyResponse | null;
  @ApiPropertyOptional({ type: MoneyResponse, nullable: true, description: 'Only with salary access' })
  expectedSalary?: MoneyResponse | null;
  @ApiProperty({ example: 'Employment visa (transferable)' }) visaStatus: string;
  @ApiProperty({ type: PersonRefResponse, nullable: true }) referrer: PersonRefResponse | null;
  @ApiProperty({
    type: String,
    example: 'Priya_Nair_CV.pdf',
    nullable: true,
    description: 'The CV file’s name; a name with cv null is from before CV uploads (no file)',
  })
  cvName: string | null;
  @ApiProperty({
    type: CandidateCvResponse,
    nullable: true,
    description: 'The CV file (BR-HIR-053): GET /hiring/candidates/:id/cv; null when none is uploaded',
  })
  cv: CandidateCvResponse | null;
  @ApiProperty({ example: 'linkedin.com/in/priya-nair' }) links: string;
  @ApiProperty({ example: '2026-10-26T08:00:00.000Z' }) consentGivenAt: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Q10: when the personal data was removed (12 months after the last activity, or by HR on request). The ' +
      'candidate is then "Removed candidate", read-only, and no longer listed',
  })
  removedAt: string | null;
  @ApiProperty({ type: [CandidateNoteResponse], description: 'Newest first' }) notes: CandidateNoteResponse[];
  @ApiProperty({ type: [CandidateApplicationResponse], description: 'Newest first' })
  declare applications: CandidateApplicationResponse[];
  @ApiProperty({ type: PersonRefResponse }) createdBy: PersonRefResponse;
  @ApiProperty() updatedAt: string;
  @ApiProperty({ type: CandidateViewerResponse }) viewer: CandidateViewerResponse;

  static fromDetail(this: void, c: CandidateDetailRecord, viewer: CandidateViewerResponse): CandidateDetailResponse {
    const money = (v: { toFixed(n: number): string } | null) =>
      v ? { amount: v.toFixed(2), currency: c.currency } : null;
    return {
      ...CandidateResponse.from(c),
      currentCity: c.currentCity,
      noticeDays: c.noticeDays,
      ...(viewer.canSeeSalary && { currentSalary: money(c.currentSalary), expectedSalary: money(c.expectedSalary) }),
      visaStatus: c.visaStatus,
      referrer: c.referrer ? person(c.referrer) : null,
      agency: c.agency,
      cvName: c.cvName,
      cv: c.cvFile ? CandidateCvResponse.from(c.cvFile) : null,
      links: c.links,
      consentGivenAt: c.consentGivenAt.toISOString(),
      removedAt: c.removedAt?.toISOString() ?? null,
      notes: c.notes.map((n) => ({ id: n.id, text: n.text, by: person(n.author), at: n.at.toISOString() })),
      applications: c.applications.map((a) => ({
        ...ApplicationSummaryResponse.from(a),
        history: a.history.map(stageChange),
      })),
      createdBy: person(c.createdBy),
      updatedAt: c.updatedAt.toISOString(),
      viewer,
    };
  }
}

export class DuplicateCandidateResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'Priya Nair' }) name: string;
  @ApiProperty({ example: 'priya.nair@example.com' }) email: string;
  @ApiProperty({ example: '+971 50 123 4567' }) phone: string;
}
