import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import type { Env } from '../../../config/env.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { notFound } from '../../../shared/errors/app-error.js';
import { dateOfDay, todayIn } from '../../../shared/time/calendar-day.js';
import { ModuleFilesService } from '../../../core/files/application/module-files.service.js';
import type { StoredFile } from '../../../generated/prisma/client.js';
import type { RequestDocumentsDto, ReviewNoteDto, WaiveDocumentsDto } from '../api/dto/document.dto.js';
import { assertCanReview, assertItemHasFiles, reviewNote, reviewOutcome } from '../domain/document-review.js';
import { ApplicationDocumentsResponse } from '../api/dto/document.response.js';
import type { StageMailResponse } from '../api/dto/mail.response.js';
import {
  addDays,
  assertCanCollect,
  assertCanRequestAgain,
  checkDueDate,
  checkReopen,
  checkWaive,
  DEFAULT_DUE_DAYS,
  DOC_CHECKLIST,
  docsCleared,
  type DocApplicationState,
} from '../domain/document.rules.js';
import {
  DocumentsRepository,
  type DocRequestRecord,
  type DocumentsApplication,
} from '../infrastructure/documents.repository.js';
import { hiringScopeOf } from './hiring-access.js';
import { MailOutboxService } from './mail-outbox.service.js';
import { documentsLinkUrl, hashLinkToken, newLinkToken } from './offer-link.token.js';

/* Use cases for pre-offer documents (spec docs/modules/hiring.md, step 5a-i, BR-HIR-023…025). No HTTP and no Prisma.
   Whoever may act on the application (full hiring access, or its job's hiring manager / recruiter — BR-HIR-022) with
   Offers → Edit asks for the documents, asks again, waives the check or reopens it; anyone else gets 404.
   Emails (step 5a-ii PR 3): each action asks for its email **after** its transaction (`MailOutboxService.forEvent`,
   never failing the action) and returns it as `mail` — Documents requested (request, ask again, reopen), Documents
   sent back or verified (complete review). The link goes into the email; a waive skips waiting documents emails. */
@Injectable()
export class DocumentsService {
  constructor(
    private readonly documents: DocumentsRepository,
    private readonly config: ConfigService<Env, true>,
    private readonly files: ModuleFilesService,
    private readonly mail: MailOutboxService,
  ) {}

  async get(applicationId: string, user: AuthUser): Promise<ApplicationDocumentsResponse> {
    return this.respond(await this.found(applicationId, user), user);
  }

  /** BR-HIR-024: ask for the documents, or ask again (same request, new "send by" date). Either way a new link for
      the candidate (step 5a-ii), returned only in this response; the earlier one stops working. */
  async request(applicationId: string, dto: RequestDocumentsDto, user: AuthUser) {
    const app = await this.found(applicationId, user);
    assertCanCollect(stateOf(app));
    const today = todayIn(app.job.requisition.location.timezone);
    const due = dto.dueDate ?? addDays(today, DEFAULT_DUE_DAYS);
    checkDueDate(due, today);
    const before = app.docRequest;
    if (before) assertCanRequestAgain(before.status);
    const token = newLinkToken();
    const after = before
      ? await this.documents.requestAgain(before, dateOfDay(due), hashLinkToken(token), actorOf(user))
      : await this.documents.create(app.id, dateOfDay(due), checklistOf(app), hashLinkToken(token), actorOf(user));
    return this.withMail(app, after, user, 'DOCS_REQUESTED', this.linkUrl(token));
  }

  /** BR-HIR-025: skip the check with a reason; makes the request when there is none (frontend waiveDocs). */
  async waive(applicationId: string, dto: WaiveDocumentsDto, user: AuthUser) {
    const app = await this.found(applicationId, user);
    assertCanCollect(stateOf(app));
    const reason = dto.reason.trim();
    checkWaive(app.docRequest?.status ?? null, reason);
    const today = todayIn(app.job.requisition.location.timezone);
    const after = await this.documents.waive(
      app.id,
      app.docRequest,
      reason,
      dateOfDay(addDays(today, DEFAULT_DUE_DAYS)),
      checklistOf(app),
      actorOf(user),
    );
    // The link stops working: documents emails still waiting would carry it.
    await this.mail.docsLinkClosed(app.id, actorOf(user));
    return this.respond({ ...app, docRequest: after }, user);
  }

  /** BR-HIR-025: a waived or declined request is asked for again, with a new link (returned only here). */
  async reopen(applicationId: string, user: AuthUser) {
    const app = await this.found(applicationId, user);
    if (!app.docRequest) throw notFound('doc_request');
    checkReopen(app.docRequest.status, stateOf(app));
    const token = newLinkToken();
    const after = await this.documents.reopen(app.docRequest, hashLinkToken(token), actorOf(user));
    return this.withMail(app, after, user, 'DOCS_REQUESTED', this.linkUrl(token));
  }

  /* ------------------------------------------------ HR's review (step 5a-ii PR 2, BR-HIR-024, D1) */

  /** Verify one item that has files, while the request is SUBMITTED (may be changed until the review is complete). */
  verifyItem(applicationId: string, key: string, user: AuthUser) {
    return this.decideItem(applicationId, key, { status: 'VERIFIED', note: null }, user);
  }

  /** Send one item back with a note for the candidate. */
  sendBackItem(applicationId: string, key: string, dto: ReviewNoteDto, user: AuthUser) {
    return this.decideItem(applicationId, key, { status: 'REJECTED', note: reviewNote(dto.note) }, user);
  }

  verifyReferral(applicationId: string, user: AuthUser) {
    return this.decideReferral(applicationId, { status: 'VERIFIED', note: null }, user);
  }

  sendBackReferral(applicationId: string, dto: ReviewNoteDto, user: AuthUser) {
    return this.decideReferral(applicationId, { status: 'REJECTED', note: reviewNote(dto.note) }, user);
  }

  /** D1: every item with files and the referral decided → VERIFIED (the offer may be created; Documents verified
      email) or NEEDS_CHANGES (the candidate fixes what was sent back, keeping everything else, on a new link that
      the Documents sent back email carries — only a link's hash is kept, so the email cannot carry the old one). */
  async completeReview(applicationId: string, user: AuthUser) {
    const { app, request } = await this.reviewable(applicationId, user);
    const token = newLinkToken();
    const after = await this.documents.completeReview(
      request.id,
      (l) => {
        assertCanReview(l.status);
        return reviewOutcome({
          items: l.items.map((i) => ({ label: i.label, status: i.status, fileCount: i._count.files })),
          referral: l.refStatus,
        });
      },
      hashLinkToken(token),
      actorOf(user),
    );
    return after.status === 'VERIFIED'
      ? this.withMail(app, after, user, 'DOCS_VERIFIED', null)
      : this.withMail(app, after, user, 'DOCS_NEEDS_CHANGES', this.linkUrl(token));
  }

  /** A file the candidate attached, streamed through the API (never a storage link); audited (file.downloaded). */
  async download(
    applicationId: string,
    fileId: string,
    user: AuthUser,
    ip?: string,
  ): Promise<{ file: StoredFile; bytes: Buffer }> {
    const app = await this.found(applicationId, user);
    if (!app.docRequest) throw notFound('document_file');
    const file = await this.documents.fileOf(app.docRequest.id, fileId);
    return { file, bytes: await this.files.read(file, { actor: actorOf(user), ip }) };
  }

  private async decideItem(
    applicationId: string,
    key: string,
    decision: { status: 'VERIFIED' | 'REJECTED'; note: string | null },
    user: AuthUser,
  ) {
    const { app, request } = await this.reviewable(applicationId, user);
    const after = await this.documents.decideItem(
      request.id,
      key,
      (l) => {
        assertCanReview(l.status);
        const item = l.items.find((i) => i.key === key);
        if (!item) throw notFound('document_item');
        assertItemHasFiles(item, item._count.files);
      },
      decision,
      actorOf(user),
    );
    return this.respond({ ...app, docRequest: after }, user);
  }

  private async decideReferral(
    applicationId: string,
    decision: { status: 'VERIFIED' | 'REJECTED'; note: string | null },
    user: AuthUser,
  ) {
    const { app, request } = await this.reviewable(applicationId, user);
    const after = await this.documents.decideReferral(
      request.id,
      (l) => assertCanReview(l.status),
      decision,
      actorOf(user),
    );
    return this.respond({ ...app, docRequest: after }, user);
  }

  /** The application (scoped) with its request, for a candidate still in the pipeline before any offer. */
  private async reviewable(applicationId: string, user: AuthUser) {
    const app = await this.found(applicationId, user);
    if (!app.docRequest) throw notFound('doc_request');
    assertCanCollect(stateOf(app));
    return { app, request: app.docRequest };
  }

  /* ---------------------------------------------------------------- helpers */

  private async found(applicationId: string, user: AuthUser): Promise<DocumentsApplication> {
    const app = await this.documents.application(applicationId, hiringScopeOf(user));
    if (!app) throw notFound('application');
    return app;
  }

  /** The response of an action that emails the candidate: the email is made after the action committed. */
  private async withMail(
    app: DocumentsApplication,
    after: DocRequestRecord,
    user: AuthUser,
    key: 'DOCS_REQUESTED' | 'DOCS_NEEDS_CHANGES' | 'DOCS_VERIFIED',
    linkUrl: string | null,
  ) {
    const mail: StageMailResponse | null = await this.mail.forEvent({
      key,
      applicationId: app.id,
      actor: actorOf(user),
      links: linkUrl ? { docs: linkUrl } : undefined,
    });
    return { ...this.respond({ ...app, docRequest: after }, user, linkUrl), mail };
  }

  private linkUrl(token: string): string {
    return documentsLinkUrl(this.config.get('APP_ORIGIN', { infer: true }), token);
  }

  private respond(
    app: DocumentsApplication & { docRequest: DocRequestRecord | null },
    user: AuthUser,
    linkUrl: string | null = null,
  ) {
    const r = app.docRequest;
    const canEdit = hasPermission(user.permissions, PERMISSIONS.hiring.offers, 'edit');
    const state = stateOf(app);
    return ApplicationDocumentsResponse.from(
      app.id,
      r,
      docsCleared(r?.status ?? null),
      checklistOf(app),
      {
        canRequest: canEdit && passes(() => (assertCanCollect(state), r && assertCanRequestAgain(r.status))),
        canWaive: canEdit && passes(() => (assertCanCollect(state), checkWaive(r?.status ?? null, 'x'))),
        canReopen: canEdit && !!r && passes(() => checkReopen(r.status, state)),
        canReview: canEdit && !!r && r.status === 'SUBMITTED' && passes(() => assertCanCollect(state)),
        canDownload: !!r && r.filesPurgedAt === null,
      },
      app.job.requisition.location.timezone,
      linkUrl,
    );
  }
}

const stateOf = (app: DocumentsApplication): DocApplicationState => ({
  stage: app.stage,
  exit: app.exit,
  hasOffer: app.offer !== null,
});

/** BR-HIR-023: the checklist of the job's country. */
const checklistOf = (app: DocumentsApplication) => DOC_CHECKLIST[app.job.requisition.location.template];

function passes(check: () => unknown): boolean {
  try {
    check();
    return true;
  } catch {
    return false;
  }
}
