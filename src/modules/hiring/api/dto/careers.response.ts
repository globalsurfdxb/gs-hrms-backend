import { ApiProperty } from '@nestjs/swagger';
import { dayOf } from '../../../../shared/time/calendar-day.js';
import type { CareersJobRecord } from '../../infrastructure/careers.repository.js';
import { EMPLOYMENT_TYPES } from './create-requisition.dto.js';

/* What the public careers page may show (BR-HIR-067, D4) — listed field by field. Never the budget, the requisition,
   the hiring manager, the recruiter, the panel, internal ids or anything about candidates. */

export class CareersNameResponse {
  @ApiProperty({ example: 'GS IT Solutions' }) name: string;
}

export class CareersLocationResponse {
  @ApiProperty({ example: 'dubai' }) id: string;
  @ApiProperty({ example: 'Dubai' }) name: string;
  @ApiProperty({ example: 'Dubai' }) city: string;
}

export class CareersJobSummaryResponse {
  @ApiProperty({ example: 'JOB-0012', description: 'Also the page address: /careers/<code>' }) code: string;
  @ApiProperty({ example: 'Network Engineer' }) title: string;
  @ApiProperty({ type: CareersNameResponse }) company: CareersNameResponse;
  @ApiProperty({ type: CareersNameResponse }) department: CareersNameResponse;
  @ApiProperty({ type: CareersLocationResponse }) location: CareersLocationResponse;
  @ApiProperty({ enum: EMPLOYMENT_TYPES }) employmentType: (typeof EMPLOYMENT_TYPES)[number];
  @ApiProperty({ example: 2 }) expMin: number;
  @ApiProperty({ example: 6 }) expMax: number;
  @ApiProperty({ example: '2026-12-31', description: 'The last day to apply, in the job’s location' })
  closingDate: string;
  @ApiProperty({ example: '2026-12-10', description: 'The day the job was created' }) postedOn: string;

  static from(this: void, j: CareersJobRecord): CareersJobSummaryResponse {
    const r = j.requisition;
    return {
      code: j.code,
      title: r.title,
      company: { name: r.company.name },
      department: { name: r.department.name },
      location: { id: r.location.id, name: r.location.name, city: r.location.city },
      employmentType: r.employmentType,
      expMin: j.expMin,
      expMax: j.expMax,
      closingDate: dayOf(j.closingDate),
      postedOn: j.createdAt.toISOString().slice(0, 10),
    };
  }
}

export class CareersListResponse {
  @ApiProperty({ type: [CareersJobSummaryResponse], description: 'Newest first' })
  jobs: CareersJobSummaryResponse[];
}

export class CareersJobResponse extends CareersJobSummaryResponse {
  @ApiProperty({ description: 'Plain text; line breaks kept' }) description: string;
  @ApiProperty({ type: [String], example: ['Cisco', 'SD-WAN'] }) skills: string[];
  @ApiProperty({ example: 'CCNA or higher' }) qualifications: string;
  @ApiProperty({
    example: true,
    description:
      'True when the apply form takes applications (BR-HIR-068: the bot check and the malware scanner are set up, or ' +
      'unscanned CVs are accepted until the move to Azure (decided 2026-12-15)). ' +
      'False: show another way to apply instead of the form.',
  })
  applyOpen: boolean;

  static fromDetail(this: void, j: CareersJobRecord, applyOpen: boolean): CareersJobResponse {
    return {
      ...CareersJobSummaryResponse.from(j),
      description: j.description,
      skills: j.skills,
      qualifications: j.qualifications,
      applyOpen,
    };
  }
}
