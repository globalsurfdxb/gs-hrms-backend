import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { notFound } from '../../../shared/errors/app-error.js';
import { dateOfDay, todayIn } from '../../../shared/time/calendar-day.js';
import type { RequestDocumentsDto, WaiveDocumentsDto } from '../api/dto/document.dto.js';
import { ApplicationDocumentsResponse } from '../api/dto/document.response.js';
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

/* Use cases for pre-offer documents (spec docs/modules/hiring.md, step 5a-i, BR-HIR-023…025). No HTTP and no Prisma.
   Whoever may act on the application (full hiring access, or its job's hiring manager / recruiter — BR-HIR-022) with
   Offers → Edit asks for the documents, asks again, waives the check or reopens it; anyone else gets 404. */
@Injectable()
export class DocumentsService {
  constructor(private readonly documents: DocumentsRepository) {}

  async get(applicationId: string, user: AuthUser): Promise<ApplicationDocumentsResponse> {
    return this.respond(await this.found(applicationId, user), user);
  }

  /** BR-HIR-024: ask for the documents, or ask again (same request, new "send by" date). */
  async request(applicationId: string, dto: RequestDocumentsDto, user: AuthUser) {
    const app = await this.found(applicationId, user);
    assertCanCollect(stateOf(app));
    const today = todayIn(app.job.requisition.location.timezone);
    const due = dto.dueDate ?? addDays(today, DEFAULT_DUE_DAYS);
    checkDueDate(due, today);
    const before = app.docRequest;
    const after = before
      ? (assertCanRequestAgain(before.status), await this.documents.requestAgain(before, dateOfDay(due), actorOf(user)))
      : await this.documents.create(app.id, dateOfDay(due), checklistOf(app), actorOf(user));
    return this.respond({ ...app, docRequest: after }, user);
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
    return this.respond({ ...app, docRequest: after }, user);
  }

  /** BR-HIR-025: a waived or declined request is asked for again. */
  async reopen(applicationId: string, user: AuthUser) {
    const app = await this.found(applicationId, user);
    if (!app.docRequest) throw notFound('doc_request');
    checkReopen(app.docRequest.status, stateOf(app));
    const after = await this.documents.reopen(app.docRequest, actorOf(user));
    return this.respond({ ...app, docRequest: after }, user);
  }

  /* ---------------------------------------------------------------- helpers */

  private async found(applicationId: string, user: AuthUser): Promise<DocumentsApplication> {
    const app = await this.documents.application(applicationId, hiringScopeOf(user));
    if (!app) throw notFound('application');
    return app;
  }

  private respond(app: DocumentsApplication & { docRequest: DocRequestRecord | null }, user: AuthUser) {
    const r = app.docRequest;
    const canEdit = hasPermission(user.permissions, PERMISSIONS.hiring.offers, 'edit');
    const state = stateOf(app);
    return ApplicationDocumentsResponse.from(app.id, r, docsCleared(r?.status ?? null), checklistOf(app), {
      canRequest: canEdit && passes(() => (assertCanCollect(state), r && assertCanRequestAgain(r.status))),
      canWaive: canEdit && passes(() => (assertCanCollect(state), checkWaive(r?.status ?? null, 'x'))),
      canReopen: canEdit && !!r && passes(() => checkReopen(r.status, state)),
    });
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
