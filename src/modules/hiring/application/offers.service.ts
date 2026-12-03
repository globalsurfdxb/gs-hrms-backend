import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { AppError, conflict, forbidden, notFound } from '../../../shared/errors/app-error.js';
import { dateOfDay, dayOf, todayIn } from '../../../shared/time/calendar-day.js';
import type {
  CreateOfferDto,
  ListOffersQuery,
  OfferSummaryQuery,
  PrepareOfferLetterDto,
  RecordOfferResponseDto,
  WithdrawAcceptanceDto,
} from '../api/dto/offer.dto.js';
import {
  OfferDetailResponse,
  OfferResponse,
  type OfferListResponse,
  type OfferSummaryResponse,
} from '../api/dto/offer.response.js';
import { docsCleared } from '../domain/document.rules.js';
import { canSeeSalary, type HiringScope } from '../domain/job-scope.js';
import { letterValues, renderLetter } from '../domain/offer-letter.js';
import {
  afterBackOut,
  afterHire,
  assertCanPrepareLetter,
  assertCanRecordResponse,
  assertCanSend,
  assertCanWithdrawAcceptance,
  assertOfferable,
  backedOutChange,
  checkOfferInput,
  declineChange,
  fillHistory,
  fromMinor,
  hireChange,
  isOverBudget,
  type JobFill,
} from '../domain/offer.rules.js';
import { OffersRepository, type OfferDetailRecord, type OfferRecord } from '../infrastructure/offers.repository.js';
import { hiringScopeOf } from './hiring-access.js';
import { clean, LettersService } from './letters.service.js';

/* Use cases for offers (spec docs/modules/hiring.md, step 5, BR-HIR-011…013, 016, 027, 028). No HTTP and no Prisma.
   Full hiring access sees every offer; anyone else only offers on their own jobs (BR-HIR-022) — another is a 404.
   Decided 2026-12-03: no approval (Q1, over budget is a flag), HR may record an answer on a SENT offer even after
   expiry with an optional note (Q6), one offer per application (D6), no offer work on a closed or filled job (D7), and
   step 5 prepares the built-in letter and sends it (D2; uploaded templates, PDF and the candidate link are step 6). */
@Injectable()
export class OffersService {
  constructor(
    private readonly offers: OffersRepository,
    private readonly letters: LettersService,
  ) {}

  async list(query: ListOffersQuery, user: AuthUser): Promise<OfferListResponse> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;
    const scope = hiringScopeOf(user);
    const { items, total } = await this.offers.list(
      scope,
      {
        status: query.status,
        locationId: query.locationId,
        jobId: query.jobId,
        applicationId: query.applicationId,
        q: query.q,
      },
      page,
      pageSize,
    );
    const rows = items.map((o) => OfferResponse.from(o, viewOf(o, scope, user)));
    // Security.md §7: a read that returns salary is audited — here once per page, naming the offers whose total it showed.
    const withSalary = rows.filter((r) => r.viewer.canSeeSalary).map((r) => r.id);
    if (withSalary.length) await this.offers.recordSalaryListView(withSalary, actorOf(user));
    return { items: rows, total, page, pageSize };
  }

  summary(query: OfferSummaryQuery, user: AuthUser): Promise<OfferSummaryResponse> {
    return this.offers.summary(hiringScopeOf(user), query.locationId);
  }

  async get(id: string, user: AuthUser): Promise<OfferDetailResponse> {
    const scope = hiringScopeOf(user);
    const o = await this.found(id, scope);
    const view = viewOf(o, scope, user);
    if (view.canSeeSalary) await this.offers.recordSalaryView(o.id, actorOf(user));
    return OfferDetailResponse.fromDetail(o, view);
  }

  /** BR-HIR-011: a DRAFT offer for a candidate at the Offer stage whose documents are verified or waived. */
  async create(applicationId: string, dto: CreateOfferDto, user: AuthUser): Promise<OfferDetailResponse> {
    const scope = hiringScopeOf(user);
    const app = await this.offers.application(applicationId, scope);
    if (!app) throw notFound('application');
    assertOfferable({ stage: app.stage, exit: app.exit, jobStatus: app.job.status });
    if (app.offer) throw conflict('offer.exists', 'This candidate already has an offer for this job');
    if (!docsCleared(app.docRequest?.status ?? null)) {
      throw conflict(
        'offer.documents_not_cleared',
        'Collect and verify the candidate’s documents first, or waive the check with a reason',
      );
    }
    const req = app.job.requisition;
    const lines = dto.lines.map((l) => ({ label: l.label.trim(), amount: l.amount }));
    const total = checkOfferInput({ ...dto, lines }, todayIn(req.location.timezone));
    const saved = await this.offers.create(
      {
        applicationId: app.id,
        companyId: req.companyId,
        locationId: req.location.id,
        currency: req.currency,
        total: fromMinor(total),
        overBudget: isOverBudget(total, req.budgetMax.toFixed(2)),
        joiningDate: dateOfDay(dto.joiningDate),
        expiryDate: dateOfDay(dto.expiryDate),
        probationMonths: dto.probationMonths,
        lines,
      },
      actorOf(user),
    );
    return this.detail(saved, scope, user);
  }

  /** BR-HIR-012 / 029 / 031: the server fills in the template in use for the offer's location and issuing company
      (company → location → built-in) with the location's signatory, and keeps the result on the offer with the
      template version and signatory used. With `html`: HR's own wording of the prepared letter (BR-HIR-032). */
  async prepareLetter(id: string, dto: PrepareOfferLetterDto, user: AuthUser): Promise<OfferDetailResponse> {
    const scope = hiringScopeOf(user);
    const o = await this.found(id, scope);
    assertCanPrepareLetter(o.status);
    if (dto.html !== undefined) return this.editLetter(o, dto, scope, user);
    const company = dto.companyId ? await this.offers.letterCompany(dto.companyId, o.location.id) : o.company;
    if (!company) {
      throw new AppError('offer.invalid_company', 'Choose an active company of the offer’s location');
    }
    const country = o.location.template;
    const job = o.application.job;
    const setup = await this.letters.forOffer(o.location.id, company);
    const signatory = setup.settings.signatory;
    const letterHtml = renderLetter(
      setup.template.html,
      letterValues({
        country,
        offer: {
          code: o.code,
          joiningDate: dayOf(o.joiningDate),
          expiryDate: dayOf(o.expiryDate),
          probationMonths: o.probationMonths,
          currency: o.currency,
          total: o.total.toFixed(2),
          lines: o.lines.map((l) => ({ label: l.label, amount: l.amount.toFixed(2) })),
        },
        candidateName: o.application.candidate.name,
        job: {
          title: job.requisition.title,
          department: job.requisition.department.name,
          employmentType: job.requisition.employmentType,
          description: job.description,
        },
        company,
        managerName: job.requisition.hiringManager.fullName,
        // Decided 2026-12-03 (J): the job's recruiter; without one, the person preparing the letter.
        recruiterName: job.recruiter?.fullName ?? user.fullName,
        signatory,
        legalEntity: setup.settings.legalEntity,
        today: todayIn(o.location.timezone),
      }),
    );
    const template = setup.template;
    const saved = await this.offers.change(
      o,
      {
        to: 'DRAFT',
        data: {
          letterHtml,
          letterAt: new Date(),
          letterTemplate: template.key,
          letterTemplateId: template.templateId,
          letterSignatoryName: signatory.name,
          letterSignatoryTitle: signatory.title,
          letterEdited: false,
          companyId: company.id,
        },
        event: `Letter prepared by ${user.fullName}`,
        audit: {
          action: 'offer.letter_prepared',
          after: { template: template.key, source: template.source, companyId: company.id },
        },
      },
      actorOf(user),
    );
    return this.detail(saved, scope, user);
  }

  /** BR-HIR-032: HR's wording of an already prepared letter — sanitised, flagged as edited, still DRAFT. Fields left
      as {{…}} still block Send (BR-HIR-012). */
  private async editLetter(o: OfferDetailRecord, dto: PrepareOfferLetterDto, scope: HiringScope, user: AuthUser) {
    if (dto.companyId) {
      throw new AppError(
        'offer.letter_edit_with_company',
        'Change the company first (that prepares the letter again), then edit the wording',
      );
    }
    if (!o.letterHtml) throw new AppError('offer.letter_required', 'Prepare the offer letter first');
    const letterHtml = clean(dto.html ?? '', 'The letter has no text in it.');
    const saved = await this.offers.change(
      o,
      {
        to: 'DRAFT',
        data: { letterHtml, letterAt: new Date(), letterEdited: true },
        event: `Letter edited by ${user.fullName}`,
        audit: { action: 'offer.letter_edited', after: { length: letterHtml.length } },
      },
      actorOf(user),
    );
    return this.detail(saved, scope, user);
  }

  /** The prepared letter as a PDF with the letterhead on every page. It carries the salary table, so it needs salary
      access (spec §6) and the download is audited (security.md §7). */
  async letterPdf(id: string, user: AuthUser): Promise<{ pdf: Buffer; fileName: string }> {
    const scope = hiringScopeOf(user);
    const o = await this.found(id, scope);
    if (!viewOf(o, scope, user).canSeeSalary) {
      throw forbidden('offer.salary_required', 'Only people who may see this offer’s salary can download the letter');
    }
    if (!o.letterHtml) throw conflict('offer.letter_required', 'Prepare the offer letter first');
    const setup = await this.letters.forOffer(o.location.id, o.company);
    const title = `Offer letter ${o.code}`;
    const pdf = await this.letters.letterPdf(o.letterHtml, setup.letterhead, title);
    await this.offers.recordLetterDownload(o.id, actorOf(user));
    return { pdf, fileName: `Offer_letter_${o.code}.pdf` };
  }

  /** BR-HIR-012: send (or send again) — the letter is ready and the candidate still at Offer on an open job (D7). */
  async send(id: string, user: AuthUser): Promise<OfferDetailResponse> {
    const scope = hiringScopeOf(user);
    const o = await this.found(id, scope);
    assertOfferable(applicationState(o));
    assertCanSend(o.status, o.letterHtml);
    const again = o.status === 'SENT';
    const saved = await this.offers.change(
      o,
      {
        to: 'SENT',
        data: { sentAt: new Date(), sentById: user.employeeId },
        event: again ? `Sent again by ${user.fullName}` : `Sent to the candidate by ${user.fullName}`,
        audit: { action: again ? 'offer.sent_again' : 'offer.sent' },
      },
      actorOf(user),
    );
    return this.detail(saved, scope, user);
  }

  /** BR-HIR-027: SENT → DRAFT, so the letter can change or the candidate can be taken out (BR-HIR-009). */
  async withdrawLink(id: string, user: AuthUser): Promise<OfferDetailResponse> {
    const scope = hiringScopeOf(user);
    const o = await this.found(id, scope);
    if (o.status !== 'SENT') throw conflict('offer.not_sent', 'Only an offer that is out with the candidate');
    const saved = await this.offers.change(
      o,
      { to: 'DRAFT', data: {}, event: `Link withdrawn by ${user.fullName}`, audit: { action: 'offer.link_withdrawn' } },
      actorOf(user),
    );
    return this.detail(saved, scope, user);
  }

  /** BR-HIR-013/028: HR records the candidate's answer. Accepting hires; declining withdraws the application. */
  async recordResponse(id: string, dto: RecordOfferResponseDto, user: AuthUser): Promise<OfferDetailResponse> {
    const scope = hiringScopeOf(user);
    const o = await this.found(id, scope);
    assertCanRecordResponse(o.status, dto.decision);
    const note = dto.note?.trim() || null;
    const answered = { respondedAt: new Date(), respondedVia: 'HR' as const, responseNote: note };
    const word = dto.decision === 'ACCEPTED' ? 'Accepted' : 'Declined';
    const common = {
      to: dto.decision,
      event: `${word} recorded by ${user.fullName}`,
      audit: {
        action: dto.decision === 'ACCEPTED' ? 'offer.accepted' : 'offer.declined',
        after: { via: 'HR', hasNote: note !== null },
      },
    };
    let saved: OfferDetailRecord;
    if (dto.decision === 'ACCEPTED') {
      // D7: a hire fills a position, so the job must still be open (or on hold).
      assertOfferable(applicationState(o));
      const before = jobFillOf(o);
      const after = afterHire(before);
      saved = await this.offers.change(
        o,
        {
          ...common,
          data: answered,
          application: { change: hireChange(o.application, o.code), action: 'application.hired' },
          job: { before, after, history: fillHistory('hired', o.application.candidate.name, o.code, before, after) },
        },
        actorOf(user),
      );
    } else {
      saved = await this.offers.change(
        o,
        {
          ...common,
          data: { ...answered, declineReason: dto.reason?.trim() || null },
          application: { change: declineChange(o.application), action: 'application.exited' },
        },
        actorOf(user),
      );
    }
    return this.detail(saved, scope, user);
  }

  /** BR-HIR-013: the candidate backed out after accepting, before an employee exists. */
  async withdrawAcceptance(id: string, dto: WithdrawAcceptanceDto, user: AuthUser): Promise<OfferDetailResponse> {
    const scope = hiringScopeOf(user);
    const o = await this.found(id, scope);
    const reason = dto.reason.trim();
    assertCanWithdrawAcceptance(o.status, o.employeeId !== null, reason);
    const before = jobFillOf(o);
    const after = afterBackOut(before);
    const saved = await this.offers.change(
      o,
      {
        to: 'DECLINED',
        data: { declineReason: reason },
        event: `Acceptance withdrawn by ${user.fullName}: ${reason}`,
        audit: { action: 'offer.acceptance_withdrawn', after: { reason } },
        application: { change: backedOutChange(reason, o.code), action: 'application.exited' },
        job: { before, after, history: fillHistory('backedOut', o.application.candidate.name, o.code, before, after) },
      },
      actorOf(user),
    );
    return this.detail(saved, scope, user);
  }

  /* ---------------------------------------------------------------- helpers */

  private async found(id: string, scope: HiringScope): Promise<OfferDetailRecord> {
    const o = await this.offers.findVisible(id, scope);
    if (!o) throw notFound('offer');
    return o;
  }

  private detail(o: OfferDetailRecord, scope: HiringScope, user: AuthUser) {
    return OfferDetailResponse.fromDetail(o, viewOf(o, scope, user));
  }
}

/** Salary on an offer: full hiring access, or the job's hiring manager or recruiter (spec §6). */
function viewOf(o: OfferRecord, scope: HiringScope, user: AuthUser) {
  const job = o.application.job;
  return {
    canEdit: hasPermission(user.permissions, PERMISSIONS.hiring.offers, 'edit'),
    canSeeSalary: canSeeSalary(scope, [
      { hiringManagerId: job.requisition.hiringManagerId, recruiterId: job.recruiterId },
    ]),
    today: todayIn(o.location.timezone),
  };
}

const applicationState = (o: OfferRecord) => ({
  stage: o.application.stage,
  exit: o.application.exit,
  jobStatus: o.application.job.status,
});

const jobFillOf = (o: OfferRecord): JobFill => ({
  filled: o.application.job.filled,
  positions: o.application.job.requisition.positions,
  status: o.application.job.status,
});
