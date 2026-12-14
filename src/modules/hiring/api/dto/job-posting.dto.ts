import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsISO8601, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';
import { IsCalendarDay } from '../../../../shared/time/is-calendar-day.decorator.js';
import { POSTING_BOARDS, POSTING_REMOVALS, type PostingBoard, type PostingRemoval } from '../../domain/job-posting.js';

/* Job board postings (job distribution B3, BR-HIR-070): a record HR keeps by hand. Nothing here reaches a board. */

const URL_RULE = { protocols: ['https', 'http'], require_protocol: true, require_tld: true };

export class CreateJobPostingDto {
  @ApiProperty({ enum: POSTING_BOARDS, example: 'NAUKRI' })
  @IsIn(POSTING_BOARDS)
  board: PostingBoard;

  @ApiPropertyOptional({ example: 'GulfTalent', maxLength: 60, description: 'For OTHER only (required there)' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  boardName?: string;

  @ApiProperty({ example: 'https://www.naukri.com/job-listings-network-engineer-1234', maxLength: 2048 })
  @IsString()
  @MaxLength(2048)
  @IsUrl(URL_RULE, { message: 'url must be the posting’s web address (https://…)' })
  url: string;

  @ApiProperty({ example: '2026-12-14', description: 'YYYY-MM-DD, the day it went live; today or earlier' })
  @IsCalendarDay({ message: 'postedOn must be a real date YYYY-MM-DD' })
  @IsISO8601({ strict: true }, { message: 'postedOn must be a real date' })
  postedOn: string;
}

/** A correction while LIVE: any of these; the board itself stays. */
export class UpdateJobPostingDto {
  @ApiPropertyOptional({ example: 'GulfTalent', maxLength: 60, description: 'For OTHER only' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  boardName?: string;

  @ApiPropertyOptional({ example: 'https://www.naukri.com/job-listings-network-engineer-1234', maxLength: 2048 })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @IsUrl(URL_RULE, { message: 'url must be the posting’s web address (https://…)' })
  url?: string;

  @ApiPropertyOptional({ example: '2026-12-12', description: 'YYYY-MM-DD; today or earlier' })
  @IsOptional()
  @IsCalendarDay({ message: 'postedOn must be a real date YYYY-MM-DD' })
  @IsISO8601({ strict: true }, { message: 'postedOn must be a real date' })
  postedOn?: string;

  @ApiProperty({
    example: '2026-12-14T09:30:00.000Z',
    description: 'The posting’s updatedAt as read (409 if it changed)',
  })
  @IsISO8601({ strict: true })
  updatedAt: string;
}

export class RemoveJobPostingDto {
  @ApiProperty({ enum: POSTING_REMOVALS, example: 'TAKEN_DOWN', description: 'TAKEN_DOWN from the board, or MISTAKE' })
  @IsIn(POSTING_REMOVALS)
  reason: PostingRemoval;

  @ApiPropertyOptional({
    example: '2026-12-14',
    description: 'YYYY-MM-DD, the day it was taken down; default today in the job’s location',
  })
  @IsOptional()
  @IsCalendarDay({ message: 'removedOn must be a real date YYYY-MM-DD' })
  @IsISO8601({ strict: true }, { message: 'removedOn must be a real date' })
  removedOn?: string;

  @ApiProperty({
    example: '2026-12-14T09:30:00.000Z',
    description: 'The posting’s updatedAt as read (409 if it changed)',
  })
  @IsISO8601({ strict: true })
  updatedAt: string;
}
