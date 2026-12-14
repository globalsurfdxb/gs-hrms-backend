import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { conflict, notFound } from '../../../shared/errors/app-error.js';
import { dateOfDay, dayOf, todayIn } from '../../../shared/time/calendar-day.js';
import type { CreateJobPostingDto, RemoveJobPostingDto, UpdateJobPostingDto } from '../api/dto/job-posting.dto.js';
import {
  JobPostingListResponse,
  JobPostingResponse,
  TakeDownListResponse,
  TakeDownPostingResponse,
} from '../api/dto/job-posting.response.js';
import {
  assertLive,
  boardLabel,
  checkNewPosting,
  checkPostingFields,
  checkRemoval,
  postingHistory,
  type PostingBoard,
} from '../domain/job-posting.js';
import { JobPostingsRepository, type PostingJob } from '../infrastructure/job-postings.repository.js';
import { assertFullHiringAccess, hiringScopeOf } from './hiring-access.js';

/* Where a job is posted on the boards (job distribution B3, BR-HIR-070; D10–D12 decided 2026-12-14). Seeing them: Jobs →
   View, scoped to the caller's jobs (BR-HIR-022; another job is a 404). Recording, correcting and removing: Jobs → Edit
   with full hiring access, as changing a job's details (BR-HIR-048, D12). Rules in domain/job-posting.ts. */

const today = (job: PostingJob) => todayIn(job.requisition.location.timezone);

@Injectable()
export class JobPostingsService {
  constructor(private readonly postings: JobPostingsRepository) {}

  async list(jobId: string, user: AuthUser): Promise<JobPostingListResponse> {
    const job = await this.found(jobId, user);
    const rows = await this.postings.list(jobId);
    return { items: rows.map((p) => JobPostingResponse.from(p, job.status, rows)) };
  }

  /** D11: every LIVE posting on a job in scope that is no longer OPEN. */
  async takeDown(user: AuthUser): Promise<TakeDownListResponse> {
    const rows = await this.postings.takeDown(hiringScopeOf(user));
    return { items: rows.map((p) => TakeDownPostingResponse.fromTakeDown(p)) };
  }

  async create(jobId: string, dto: CreateJobPostingDto, user: AuthUser): Promise<JobPostingResponse> {
    await this.found(jobId, user);
    assertFullHiringAccess(user);
    const saved = await this.postings.create(
      jobId,
      (job) =>
        checkNewPosting(
          { board: dto.board, boardName: dto.boardName ?? '', url: dto.url, postedOn: dto.postedOn },
          job.status,
          today(job),
        ),
      (f) => ({
        history: postingHistory.recorded(boardLabel(f.board, f.boardName)),
        action: 'job_posting.recorded',
        after: { board: f.board, boardName: f.boardName, url: f.url, postedOn: f.postedOn },
      }),
      actorOf(user),
    );
    return this.one(jobId, saved.id, user);
  }

  /** A correction while LIVE (board name, link, date); the board itself stays. */
  async update(jobId: string, id: string, dto: UpdateJobPostingDto, user: AuthUser): Promise<JobPostingResponse> {
    await this.found(jobId, user);
    assertFullHiringAccess(user);
    this.settle(
      await this.postings.change(
        jobId,
        id,
        new Date(dto.updatedAt),
        (p, job) => {
          assertLive(p);
          const was = { boardName: p.boardName, url: p.url, postedOn: dayOf(p.postedOn) };
          const next = checkPostingFields(
            {
              board: p.board as PostingBoard,
              boardName: dto.boardName ?? p.boardName,
              url: dto.url ?? p.url,
              postedOn: dto.postedOn ?? was.postedOn,
            },
            today(job),
          );
          const changed = (['boardName', 'url', 'postedOn'] as const).filter((k) => next[k] !== was[k]);
          if (!changed.length) return null;
          const pick = (v: typeof was) => Object.fromEntries(changed.map((k) => [k, v[k]]));
          return {
            data: { boardName: next.boardName, url: next.url, postedOn: dateOfDay(next.postedOn) },
            write: {
              history: postingHistory.corrected(boardLabel(p.board, next.boardName), changed.map(FIELD_NAME)),
              action: 'job_posting.corrected',
              before: pick(was),
              after: pick(next),
            },
          };
        },
        actorOf(user),
      ),
    );
    return this.one(jobId, id, user);
  }

  /** Taken down from the board, or recorded by mistake. Final: a repost is a new record. */
  async remove(jobId: string, id: string, dto: RemoveJobPostingDto, user: AuthUser): Promise<JobPostingResponse> {
    await this.found(jobId, user);
    assertFullHiringAccess(user);
    const actor = actorOf(user);
    this.settle(
      await this.postings.change(
        jobId,
        id,
        new Date(dto.updatedAt),
        (p, job) => {
          assertLive(p);
          const removedOn = dto.removedOn ?? today(job);
          checkRemoval(removedOn, dayOf(p.postedOn), today(job));
          return {
            data: {
              status: 'REMOVED',
              removedOn: dateOfDay(removedOn),
              removedReason: dto.reason,
              removedById: actor.id,
            },
            write: {
              history: postingHistory.removed(boardLabel(p.board, p.boardName), dto.reason),
              action: 'job_posting.removed',
              before: { status: 'LIVE' },
              after: { status: 'REMOVED', reason: dto.reason, removedOn },
            },
          };
        },
        actor,
      ),
    );
    return this.one(jobId, id, user);
  }

  private settle(r: Awaited<ReturnType<JobPostingsRepository['change']>>): void {
    if (r === 'missing') throw notFound('job_posting');
    if (r === 'changed')
      throw conflict('job_posting.changed', 'This posting was changed just now. Reload it and try again.');
  }

  private async one(jobId: string, id: string, user: AuthUser): Promise<JobPostingResponse> {
    const job = await this.found(jobId, user);
    const rows = await this.postings.list(jobId);
    const p = rows.find((r) => r.id === id);
    if (!p) throw notFound('job_posting');
    return JobPostingResponse.from(p, job.status, rows);
  }

  private async found(jobId: string, user: AuthUser): Promise<PostingJob> {
    const job = await this.postings.job(jobId, hiringScopeOf(user));
    if (!job) throw notFound('job');
    return job;
  }
}

const FIELD_NAME = (k: 'boardName' | 'url' | 'postedOn') =>
  ({ boardName: 'board name', url: 'link', postedOn: 'posting date' })[k];
