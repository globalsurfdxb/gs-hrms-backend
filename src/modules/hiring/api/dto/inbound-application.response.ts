import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CANDIDATE_SOURCES } from '../../domain/candidate.rules.js';
import type { InboundRecord } from '../../infrastructure/inbound-applications.repository.js';
import { INBOUND_STATUSES } from './inbound-application.dto.js';

class InboundJobRef {
  @ApiProperty({ example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a10' }) id: string;
  @ApiProperty({ example: 'JOB-0012' }) code: string;
  @ApiProperty({ example: 'Network Engineer' }) title: string;
}

class InboundCv {
  @ApiProperty({ example: 'Priya-CV.pdf' }) fileName: string;
  @ApiProperty({ example: 'application/pdf' }) contentType: string;
  @ApiProperty({ example: 182044 }) sizeBytes: number;
  @ApiProperty({
    enum: ['PENDING', 'CLEAN', 'INFECTED', 'NOT_SCANNED'],
    description:
      'The malware scan: PENDING = being checked (no download yet); INFECTED = deleted, discard it; NOT_SCANNED = ' +
      'taken without a scan while no scanner runs (CAREERS_ALLOW_UNSCANNED_CVS) — downloadable, open with care',
  })
  scan: 'PENDING' | 'CLEAN' | 'INFECTED' | 'NOT_SCANNED';
}

class InboundMatch {
  @ApiProperty({
    nullable: true,
    example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a22',
    description: 'Null when the candidate on file is not one you may see (ask HR to add them to your job)',
  })
  candidateId: string | null;
  @ApiProperty({ nullable: true, example: 'Priya Nair' }) name: string | null;
  @ApiProperty({ example: false, description: 'Already applied to this job — accepting is refused' })
  alreadyOnJob: boolean;
}

class PersonRef {
  @ApiProperty({ example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a04' }) id: string;
  @ApiProperty({ example: 'Aisha Rahman' }) name: string;
}

/* One application from the careers page (BR-HIR-068/069). Sent by someone without an account: show every text as plain
   text. */
export class InboundApplicationResponse {
  @ApiProperty({ example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a30' }) id: string;
  @ApiProperty({ type: InboundJobRef }) job: InboundJobRef;
  @ApiProperty({ enum: CANDIDATE_SOURCES, example: 'NAUKRI' }) source: string;
  @ApiProperty({ example: 'Priya Nair' }) name: string;
  @ApiProperty({ example: 'priya.nair@example.com' }) email: string;
  @ApiProperty({ example: '+971 50 123 4567' }) phone: string;
  @ApiProperty({ example: 'Dubai' }) currentCity: string;
  @ApiProperty({ example: 4.5 }) experienceYears: number;
  @ApiProperty({ example: 30 }) noticeDays: number;
  @ApiProperty({ example: 'Five years of SD-WAN work.', description: 'Plain text, line breaks kept' }) message: string;
  @ApiProperty({ example: '2026-12-14T09:30:00.000Z' }) consentAt: string;
  @ApiProperty({ type: InboundCv }) cv: InboundCv;
  @ApiProperty({ enum: INBOUND_STATUSES }) status: string;
  @ApiProperty({
    type: InboundMatch,
    nullable: true,
    description: 'NEW only: a candidate on file with the same email or phone (D5) — accepting adds them to the job',
  })
  match: InboundMatch | null;
  @ApiPropertyOptional({ nullable: true, description: 'Accepted: the candidate' }) candidateId: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Accepted: the application on the job' })
  applicationId: string | null;
  @ApiProperty({ type: PersonRef, nullable: true }) decidedBy: PersonRef | null;
  @ApiProperty({ nullable: true, example: null }) decidedAt: string | null;
  @ApiProperty({ example: '2026-12-14T09:30:00.000Z' }) createdAt: string;

  static from(this: void, r: InboundRecord, match: InboundMatch | null): InboundApplicationResponse {
    return {
      id: r.id,
      job: { id: r.job.id, code: r.job.code, title: r.job.requisition.title },
      source: r.source,
      name: r.name,
      email: r.email,
      phone: r.phone,
      currentCity: r.currentCity,
      experienceYears: Number(r.experienceYears),
      noticeDays: r.noticeDays,
      message: r.message,
      consentAt: r.consentAt.toISOString(),
      cv: {
        fileName: r.cvFile.originalName,
        contentType: r.cvFile.contentType,
        sizeBytes: r.cvFile.sizeBytes,
        scan: r.cvFile.scanStatus,
      },
      status: r.status,
      match,
      candidateId: r.candidateId,
      applicationId: r.applicationId,
      decidedBy: r.decidedBy ? { id: r.decidedBy.id, name: r.decidedBy.fullName } : null,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  }
}

export class InboundApplicationListResponse {
  @ApiProperty({ type: [InboundApplicationResponse], description: 'Newest first' })
  items: InboundApplicationResponse[];
  @ApiProperty({ example: 12 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 50 }) pageSize: number;
}
