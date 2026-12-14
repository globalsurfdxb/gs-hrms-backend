import { ApiProperty } from '@nestjs/swagger';
import { dayOf } from '../../../../shared/time/calendar-day.js';
import { boardLabel, needsTakeDown, offerRepost, POSTING_BOARDS, POSTING_REMOVALS } from '../../domain/job-posting.js';
import type { PostingJob, PostingRecord } from '../../infrastructure/job-postings.repository.js';
import { RefResponse } from './common.response.js';

/* Where a job is posted (job distribution B3, BR-HIR-070). */

export class JobPostingResponse {
  @ApiProperty() id: string;
  @ApiProperty({ enum: POSTING_BOARDS, example: 'NAUKRI' }) board: string;
  @ApiProperty({ example: '', description: 'For OTHER: the board’s name; empty otherwise' }) boardName: string;
  @ApiProperty({ example: 'Naukri', description: 'What to show: the board, or the name typed for OTHER' })
  label: string;
  @ApiProperty({ example: 'https://www.naukri.com/job-listings-network-engineer-1234' }) url: string;
  @ApiProperty({ example: '2026-12-14', description: 'YYYY-MM-DD' }) postedOn: string;
  @ApiProperty({ enum: ['LIVE', 'REMOVED'] }) status: string;
  @ApiProperty({ example: null, nullable: true, type: String, description: 'YYYY-MM-DD' }) removedOn: string | null;
  @ApiProperty({ enum: POSTING_REMOVALS, nullable: true }) removedReason: string | null;
  @ApiProperty({
    description: 'D11: LIVE while the job is not OPEN — take it down from the board, then mark it removed',
  })
  takeDown: boolean;
  @ApiProperty({
    description: 'D11: the job is open again and this one was taken down, with nothing live on that board',
  })
  repost: boolean;
  @ApiProperty({ type: RefResponse }) createdBy: RefResponse;
  @ApiProperty({ type: RefResponse, nullable: true }) removedBy: RefResponse | null;
  @ApiProperty() createdAt: string;
  @ApiProperty({ description: 'Send it back on a correction or removal' }) updatedAt: string;

  static from(this: void, p: PostingRecord, jobStatus: string, all: readonly PostingRecord[]): JobPostingResponse {
    return {
      id: p.id,
      board: p.board,
      boardName: p.boardName,
      label: boardLabel(p.board, p.boardName),
      url: p.url,
      postedOn: dayOf(p.postedOn),
      status: p.status,
      removedOn: p.removedOn ? dayOf(p.removedOn) : null,
      removedReason: p.removedReason,
      takeDown: needsTakeDown(p, jobStatus),
      repost: offerRepost(p, jobStatus, all),
      createdBy: { id: p.createdBy.id, name: p.createdBy.fullName },
      removedBy: p.removedBy ? { id: p.removedBy.id, name: p.removedBy.fullName } : null,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    };
  }
}

export class JobPostingListResponse {
  @ApiProperty({ type: [JobPostingResponse], description: 'Newest posting date first' }) items: JobPostingResponse[];
}

class TakeDownJob {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'JOB-0012' }) code: string;
  @ApiProperty({ example: 'Network Engineer' }) title: string;
  @ApiProperty({ enum: ['DRAFT', 'ON_HOLD', 'CLOSED', 'FILLED'] }) status: string;
}

export class TakeDownPostingResponse extends JobPostingResponse {
  @ApiProperty({ type: TakeDownJob }) job: TakeDownJob;

  static fromTakeDown(this: void, p: PostingRecord & { job: PostingJob }): TakeDownPostingResponse {
    return {
      ...JobPostingResponse.from(p, p.job.status, [p]),
      job: { id: p.job.id, code: p.job.code, title: p.job.requisition.title, status: p.job.status },
    };
  }
}

export class TakeDownListResponse {
  @ApiProperty({ type: [TakeDownPostingResponse], description: 'Oldest posting first, at most 500' })
  items: TakeDownPostingResponse[];
}
