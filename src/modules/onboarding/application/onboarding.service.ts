import { Injectable, type OnModuleInit } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { assertCanAssign } from '../../../core/iam/role.rules.js';
import { FieldCipher, mask } from '../../../shared/crypto/field-cipher.js';
import { AppError, conflict, forbidden, notFound } from '../../../shared/errors/app-error.js';
import { dayOf, todayIn } from '../../../shared/time/calendar-day.js';
import { EmployeesOnboardingWriter } from '../../employees/employees.public.js';
import { hasFullHiringAccess, HiringHandoffService } from '../../hiring/hiring.public.js';
import { LocationsService } from '../../org/org.public.js';
import type {
  ApproveOnboardingDto,
  DiscardOnboardingQuery,
  OnboardingVersionDto,
  SendBackOnboardingDto,
  ListOnboardingQuery,
  SalaryPreviewDto,
  SaveOnboardingDto,
  StartOnboardingDto,
} from '../api/dto/onboarding.dto.js';
import type {
  OnboardingListResponse,
  OnboardingResponse,
  OnboardingRowResponse,
  OnboardingSummaryResponse,
  ReadyOffersResponse,
  SalaryPreviewResponse,
} from '../api/dto/onboarding.response.js';
import {
  afterLocationChange,
  assertDiscardable,
  assertEditable,
  BANK_SECRETS,
  IDENTITY_SECRETS,
  mergeDetails,
  mergeSecrets,
  nameOf,
  progressOf,
  RESERVED_KEYS,
  SECTIONS,
  SENSITIVE,
  type BankSection,
  type Draft,
  type IdentitySection,
  type Section,
  type Template,
} from '../domain/onboarding-draft.js';
import { prefillDraft } from '../domain/prefill.js';
import { statutoryPreview } from '../domain/statutory.js';
import {
  assertDecidable,
  assertMayGrantRole,
  assertNotEditor,
  assertNotOwnSubmission,
  editorsOf,
  assertResubmittable,
  assertSubmittable,
  keptAfterApproval,
  placed,
  requiredProblems,
  type SubmitProblem,
} from '../domain/submit.rules.js';
import { slotsFor, slotsNotIn } from '../domain/documents.js';
import { linkOpen, type FormStatus } from '../domain/joining-form.js';
import { autoFill, verifiedFileIds } from '../domain/pre-offer.js';
import { documentsView, OnboardingDocumentsService } from './onboarding-documents.service.js';
import { toNewEmployee } from './new-employee.mapper.js';
import { OnboardingRepository, type CaseRecord } from '../infrastructure/onboarding.repository.js';

/* Onboarding cases, O1a (spec onboarding-offboarding.md Part A; decided 2026-12-04 D1–D14): start (from an accepted
   offer, prefilled — or by hand), save the wizard's steps, preview statutory figures, discard, list and tiles.
   Submit, approval and the offer link come in O1b.
   - Access (spec §6, D3/D5): Onboarding → View / Add / Edit / Delete, every location, anyone with the permission may
     continue a case. Identity & bank sections need Identity & bank (View to read masked, Edit to change); salary
     needs Salary (View / Edit). Ready offers and starting from an offer also need Offers → View (they show the offer).
   - Discard: a DRAFT; your own with Edit, anyone else's with Delete. */

const DOC_KEY = 60;
const DOC_TEXT = 500;
const DOC_ENTRIES = 30;

@Injectable()
export class OnboardingService implements OnModuleInit {
  constructor(
    private readonly cases: OnboardingRepository,
    private readonly hiring: HiringHandoffService,
    private readonly locations: LocationsService,
    private readonly cipher: FieldCipher,
    private readonly employees: EmployeesOnboardingWriter,
    private readonly documents: OnboardingDocumentsService,
  ) {}

  /** BR-ONB-009: when Hiring withdraws an acceptance, the offer's draft is discarded in Hiring's transaction; its
      files are deleted by a job once that has committed. */
  onModuleInit() {
    this.hiring.onAcceptanceWithdrawn(async (offerId, actor, tx) => {
      if (await this.cases.discardForOffer(tx, offerId, actor)) await this.documents.purgeLater();
    });
  }

  async list(q: ListOnboardingQuery): Promise<OnboardingListResponse> {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 50;
    const { items, total } = await this.cases.list(q, page, pageSize);
    return { items: items.map(row), total, page, pageSize };
  }

  /** The list tiles (frontend §4.8), over open cases in every location (D5). */
  async summary(now = new Date()): Promise<OnboardingSummaryResponse> {
    const open = await this.cases.openCases();
    const today = now.toISOString().slice(0, 10);
    const in30 = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10);
    const notDone = open.filter((c) => c.status !== 'APPROVED');
    return {
      inProgress: open.filter((c) => c.status === 'DRAFT' || c.status === 'SENT_BACK').length,
      awaitingApproval: open.filter((c) => c.status === 'PENDING_APPROVAL').length,
      startingIn30Days: notDone.filter((c) => {
        const d = c.joiningDate?.toISOString().slice(0, 10);
        return !!d && d >= today && d <= in30;
      }).length,
      averageProgress: notDone.length
        ? Math.round(notDone.reduce((n, c) => n + progressOf(c.step), 0) / notDone.length)
        : null,
    };
  }

  async readyOffers(user: AuthUser): Promise<ReadyOffersResponse> {
    assertOffers(user);
    const offers = await this.hiring.acceptedNotLinked();
    const taken = await this.cases.offersWithCase(offers.map((o) => o.offerId));
    return {
      items: offers
        .filter((o) => !taken.has(o.offerId))
        .map((o) => ({
          offerId: o.offerId,
          code: o.code,
          candidateName: o.candidate.name,
          jobTitle: o.jobTitle,
          locationId: o.locationId,
          joiningDate: o.joiningDate,
        })),
    };
  }

  /** BR-ONB-001 / BR-ONB-016: from an accepted offer not yet linked (prefilled), or by hand (D11). */
  async start(dto: StartOnboardingDto, user: AuthUser): Promise<OnboardingResponse> {
    if (dto.offerId) {
      assertOffers(user);
      const offer = await this.hiring.offer(dto.offerId);
      if (!offer) throw notFound('offer');
      if (offer.status !== 'ACCEPTED') {
        throw conflict('onboarding.offer_not_accepted', 'Only an accepted offer can start an onboarding');
      }
      if (offer.employeeId) throw conflict('onboarding.offer_linked', 'This offer already has an employee');
      const open = await this.cases.openCaseForOffer(offer.offerId);
      if (open) {
        throw new AppError('onboarding.exists', `${open.code} is already open for this offer`, 409, {
          onboardingId: open.id,
        });
      }
      const loc = await this.location(offer.locationId);
      // Q19 (hiring 5a-ii PR 4): verified pre-offer files with an obvious slot fill it — linked, not copied. They no
      // longer change once an offer exists (hiring refuses document changes then).
      const pre = await this.hiring.preOfferDocuments(offer.offerId);
      const saved = await this.cases.create(
        {
          offerId: offer.offerId,
          locationId: offer.locationId,
          name: offer.candidate.name.trim(),
          joiningDate: new Date(`${offer.joiningDate}T00:00:00Z`),
          draft: prefillDraft(offer, loc),
          reused: autoFill(slotsFor(loc.template), pre?.items ?? []),
        },
        actorOf(user),
      );
      return this.response(saved, user);
    }
    if (!dto.locationId || !dto.name?.trim()) {
      throw new AppError(
        'onboarding.start_invalid',
        'Give an accepted offer, or a work location and the joiner’s name',
      );
    }
    await this.location(dto.locationId);
    const name = dto.name.trim().replace(/\s+/g, ' ');
    const saved = await this.cases.create(
      { offerId: null, locationId: dto.locationId, name, joiningDate: null, draft: { personal: { fullName: name } } },
      actorOf(user),
    );
    return this.response(saved, user);
  }

  async get(id: string, user: AuthUser): Promise<OnboardingResponse> {
    return this.response(await this.found(id), user);
  }

  /** Save one or more steps (lenient; checked at submit). Each section sent replaces the stored one; secrets left out
      are kept (BR-ONB-017). Identity / bank / document details need Identity & bank → Edit, salary needs Salary →
      Edit (403 otherwise). A new work location clears what depends on it. */
  async save(id: string, dto: SaveOnboardingDto, user: AuthUser): Promise<OnboardingResponse> {
    const before = await this.found(id);
    assertEditable(before.status);
    stale(before, dto.updatedAt);
    const sent = SECTIONS.filter((s) => dto[s] !== undefined);
    for (const s of sent) assertSection(s, user, 'edit');
    if (dto.documents && Object.keys(dto.documents.details).length) assertSection('identity', user, 'edit');

    let draft = structuredClone(before.draft as Draft);
    let locationId = before.locationId;
    let template = before.location.template as Template;
    if (dto.locationId && dto.locationId !== before.locationId) {
      if (before.offerId) {
        throw conflict('onboarding.location_from_offer', 'The work location comes from the offer');
      }
      const loc = await this.location(dto.locationId);
      // Uploaded files stay when the new location's list has their slot; any other must be removed first (O3).
      const stranded = slotsNotIn(
        loc.template,
        before.documents.map((d) => d.slot),
      );
      if (stranded.length) {
        throw new AppError(
          'onboarding.documents_not_in_location',
          'Remove the uploaded documents the new work location does not use first',
          409,
          { slots: stranded },
        );
      }
      const moved = afterLocationChange(draft);
      // A move clears identity, bank, document details and salary: only someone who may change them may do that.
      if (
        differs(draft.identity, moved.identity) ||
        differs(draft.bank, moved.bank) ||
        Object.keys(draft.documents?.details ?? {}).length
      ) {
        assertSection('identity', user, 'edit');
      }
      if (draft.salary?.earnings.length || draft.salary?.deductions.length) assertSection('salary', user, 'edit');
      locationId = loc.id;
      template = loc.template;
      draft = moved;
    }

    const seal = (plain: string) => this.cipher.encrypt(plain);
    if (dto.personal) draft.personal = clean(dto.personal);
    if (dto.employment) draft.employment = clean(dto.employment);
    if (dto.identity)
      draft.identity = mergeSecrets<IdentitySection>(
        draft.identity,
        clean(dto.identity) as IdentitySection,
        IDENTITY_SECRETS,
        seal,
      );
    if (dto.bank)
      draft.bank = mergeSecrets<BankSection>(draft.bank, clean(dto.bank) as BankSection, BANK_SECRETS, seal);
    if (dto.emergency) draft.emergency = dto.emergency.map((e) => ({ ...e }));
    if (dto.experience)
      draft.experience = { totalExperience: dto.experience.totalExperience, rows: [...dto.experience.rows] };
    if (dto.education) draft.education = dto.education.map((e) => ({ ...e }));
    if (dto.family) draft.family = dto.family.map((f) => ({ ...f }));
    if (dto.salary) {
      draft.salary = {
        earnings: dto.salary.earnings.map((l) => ({ label: l.label.trim(), amount: l.amount })),
        deductions: dto.salary.deductions.map((l) => ({ label: l.label.trim(), amount: l.amount })),
        pfFullWage: dto.salary.pfFullWage,
        unmapped: draft.salary?.unmapped ?? [],
      };
    }
    if (dto.documents) {
      checkDocMap(dto.documents.expiries, /^\d{4}-\d{2}-\d{2}$/);
      checkDocMap(dto.documents.details);
      draft.documents = {
        expiries: { ...dto.documents.expiries },
        details: mergeDetails(draft.documents?.details, dto.documents.details, seal),
        notifyEmployee: dto.documents.notifyEmployee,
        reminderDays: [...new Set(dto.documents.reminderDays)].sort((a, b) => b - a),
        reminderTo: [...new Set(dto.documents.reminderTo)],
      };
    }
    if (dto.assets) draft.assets = { flags: [...new Set(dto.assets.flags)] };

    const roleId = draft.employment?.roleId || null;
    if (roleId && roleId !== before.requestedRoleId && !(await this.cases.roleExists(roleId))) {
      throw new AppError('onboarding.invalid_role', 'That role does not exist');
    }
    const joining = draft.employment?.joiningDate || null;
    const saved = await this.cases.save(
      before,
      {
        draft,
        step: Math.max(before.step, dto.step ?? before.step),
        name: nameOf(draft.personal, template) ?? before.name,
        joiningDate: joining ? new Date(`${joining}T00:00:00Z`) : null,
        locationId,
        requestedRoleId: roleId,
      },
      [...sent, ...(locationId !== before.locationId ? ['location'] : [])],
      actorOf(user),
    );
    return this.response(saved, user);
  }

  /** BR-ONB-007: the statutory figures for typed lines, for this case's location (nothing saved). */
  async salaryPreview(id: string, dto: SalaryPreviewDto, user: AuthUser): Promise<SalaryPreviewResponse> {
    assertSection('salary', user, 'view');
    const c = await this.found(id);
    return preview(c, dto);
  }

  /** D14 / BR-ONB-009: discard a DRAFT — the case stays in the history, its answers are wiped. */
  async discard(id: string, q: DiscardOnboardingQuery, user: AuthUser): Promise<void> {
    const before = await this.found(id);
    assertDiscardable(before.status);
    if (!mayDiscard(before, user)) {
      throw forbidden(
        'onboarding.discard_not_allowed',
        'Someone else started this onboarding: discarding it needs Delete',
      );
    }
    stale(before, q.updatedAt);
    const actor = actorOf(user);
    await this.cases.discard(before, null, actor);
    if (before.documents.length) await this.documents.purgeSoon();
    // BR-ONB-024: the joining form link died with the case — a joining email still waiting would carry it.
    if (before.offerId && before.joiningForm) await this.hiring.joiningFormClosed(before.offerId, actor);
  }

  /** BR-ONB-010/011/012/015: every step checked; the employee (ONBOARDING, role Employee, GS-NNN) is created with
      everything the wizard holds and the offer linked to it, in one transaction. 400 onboarding.incomplete lists the
      problems by step. */
  async submit(id: string, dto: OnboardingVersionDto, user: AuthUser): Promise<OnboardingResponse> {
    const before = await this.found(id);
    assertSubmittable(before.status);
    stale(before, dto.updatedAt);
    const employee = await this.checked(before);
    const actor = actorOf(user);
    // Q19: every verified pre-offer file becomes the employee's too, not only those in a slot.
    const preOffer = verifiedFileIds((await this.documents.preOffer(before))?.items ?? []);
    const saved = await this.cases.submit(
      before,
      async (tx) => {
        const e = await this.employees.create(employee, actor, tx);
        if (before.offerId) {
          await this.hiring.linkHire(before.offerId, { id: e.id, code: e.employeeCode }, actor, tx);
        }
        return { id: e.id, code: e.employeeCode };
      },
      (tx, employeeId, fileIds) => this.documents.adopt(tx, employeeId, [...new Set([...fileIds, ...preOffer])], actor),
      actor,
    );
    // BR-ONB-024: a submitted case closes the joining form link (BR-ONB-003) — skip a joining email still waiting.
    if (before.offerId && before.joiningForm) await this.hiring.joiningFormClosed(before.offerId, actor);
    return this.response(saved, user);
  }

  /** BR-ONB-006: a sent-back case, corrected: checked again and written over the employee's record. */
  async resubmit(id: string, dto: OnboardingVersionDto, user: AuthUser): Promise<OnboardingResponse> {
    const before = await this.found(id);
    assertResubmittable(before.status);
    stale(before, dto.updatedAt);
    const employee = await this.checked(before, before.employeeId!);
    const actor = actorOf(user);
    const saved = await this.cases.resubmit(
      before,
      (tx) => this.employees.replace(before.employeeId!, employee, actor, tx),
      actor,
    );
    return this.response(saved, user);
  }

  /** D2 / D6 / BR-ONB-005/013/014: the employee becomes ACTIVE with the requested role. Not by the submitter; a role
      only by someone who holds all its permissions (BR-IAM-006), Super Admin / HR only by a Super Admin. */
  async approve(id: string, dto: ApproveOnboardingDto, user: AuthUser): Promise<OnboardingResponse> {
    const before = await this.found(id);
    assertDecidable(before.status);
    stale(before, dto.updatedAt);
    assertNotOwnSubmission(before.submittedById, user.employeeId);
    let roleId = await this.employees.employeeRoleId();
    if (before.requestedRoleId && before.requestedRoleId !== roleId) {
      const role = await this.cases.role(before.requestedRoleId);
      if (!role) throw conflict('onboarding.invalid_role', 'The requested role no longer exists. Send it back.');
      assertMayGrantRole(role, user);
      assertCanAssign(
        user.permissions,
        [],
        role.permissions.map((g) => g.key),
      );
      roleId = role.id;
    }
    assertNotEditor(editorsOf(before.events), user.employeeId);
    const actor = actorOf(user);
    const saved = await this.cases.decide(
      before,
      {
        to: 'APPROVED',
        note: dto.note?.trim() || null,
        draft: keptAfterApproval(before.draft as Draft),
        also: (tx) => this.employees.activate(before.employeeId!, roleId, actor, tx),
      },
      actor,
    );
    return this.response(saved, user);
  }

  /** BR-ONB-005/014: back to the person filling it in, with a note. The employee stays ONBOARDING. */
  async sendBack(id: string, dto: SendBackOnboardingDto, user: AuthUser): Promise<OnboardingResponse> {
    const before = await this.found(id);
    assertDecidable(before.status);
    stale(before, dto.updatedAt);
    assertNotOwnSubmission(before.submittedById, user.employeeId);
    const note = dto.note.trim();
    if (!note) throw new AppError('onboarding.note_required', 'Say what needs to change');
    const saved = await this.cases.decide(before, { to: 'SENT_BACK', note }, actorOf(user));
    return this.response(saved, user);
  }

  /* ---------------------------------------------------------------- helpers */

  /** The employee record the case would create, or 400 onboarding.incomplete with every problem by wizard step. */
  private async checked(c: CaseRecord, employeeId?: string) {
    const loc = await this.location(c.locationId);
    const draft = c.draft as Draft;
    const problems: SubmitProblem[] = requiredProblems(draft, {
      template: loc.template,
      phoneDigits: loc.phoneDigits,
      today: todayIn(loc.timezone),
    });
    const roleId = draft.employment?.roleId;
    if (roleId && !(await this.cases.roleExists(roleId))) {
      problems.push({ step: 2, field: 'employment.roleId', message: 'The requested role does not exist' });
    }
    const employee = toNewEmployee(draft, {
      template: loc.template,
      locationId: loc.id,
      phoneCode: loc.phoneCode,
      reveal: (cipherText) => this.cipher.decrypt(cipherText),
    });
    const seen = new Set(problems.map((x) => x.field));
    for (const x of (await this.employees.problems(employee, employeeId)).map(placed)) {
      if (!seen.has(x.field)) problems.push(x);
      seen.add(x.field);
    }
    if (problems.length) {
      problems.sort((a, b) => a.step - b.step);
      throw new AppError('onboarding.incomplete', 'Some steps need attention before this can be submitted', 400, {
        problems,
      });
    }
    return employee;
  }

  private async found(id: string): Promise<CaseRecord> {
    const c = await this.cases.find(id);
    if (!c) throw notFound('onboarding');
    return c;
  }

  private async location(id: string) {
    try {
      return await this.locations.get(id);
    } catch (e) {
      if (e instanceof AppError && e.status === 404) {
        throw new AppError('onboarding.invalid_location', 'That work location does not exist');
      }
      throw e;
    }
  }

  private async response(c: CaseRecord, user: AuthUser): Promise<OnboardingResponse> {
    const pre = await this.documents.preOffer(c);
    const d = c.draft as Draft;
    const may = (f: string, a: 'view' | 'edit') => hasPermission(user.permissions, f, a);
    const idView = may(PERMISSIONS.employee.identityBank, 'view');
    const salaryView = may(PERMISSIONS.employee.salary, 'view');
    const shown = (cipherText: string | undefined) => (cipherText ? mask(this.cipher.decrypt(cipherText)) : undefined);
    const masked = <T extends object>(s: T | undefined, secrets: readonly string[]) => {
      const out: Record<string, string | undefined> = { ...((s ?? {}) as Record<string, string | undefined>) };
      for (const k of secrets) if (out[k]) out[k] = shown(out[k]);
      return out as T;
    };
    const docs = d.documents;
    const jf = c.joiningForm;
    const editable = may(PERMISSIONS.employee.onboarding, 'edit') && (c.status === 'DRAFT' || c.status === 'SENT_BACK');
    return {
      ...row(c),
      location: {
        id: c.location.id,
        name: c.location.name,
        template: c.location.template,
        currency: c.location.currency,
        phoneCode: c.location.phoneCode,
        phoneDigits: c.location.phoneDigits,
      },
      employeeId: c.employeeId,
      employee: c.employee
        ? { id: c.employee.id, employeeCode: c.employee.employeeCode, status: c.employee.employmentStatus }
        : null,
      requestedRole: c.requestedRole ? { id: c.requestedRole.id, name: c.requestedRole.name } : null,
      submittedBy: person(c.submittedBy),
      submittedAt: c.submittedAt?.toISOString() ?? null,
      decidedBy: person(c.decidedBy),
      decidedAt: c.decidedAt?.toISOString() ?? null,
      decisionNote: c.decisionNote,
      personal: { ...d.personal },
      employment: { ...d.employment },
      identity: idView ? masked(d.identity, IDENTITY_SECRETS) : null,
      emergency: d.emergency ?? [],
      experience: d.experience ?? { totalExperience: '', rows: [] },
      education: d.education ?? [],
      family: d.family ?? [],
      bank: idView ? masked(d.bank, BANK_SECRETS) : null,
      salary:
        salaryView && d.salary
          ? {
              earnings: d.salary.earnings,
              deductions: d.salary.deductions,
              pfFullWage: d.salary.pfFullWage,
              unmapped: d.salary.unmapped ?? [],
              preview: preview(c, d.salary),
            }
          : salaryView
            ? {
                earnings: [],
                deductions: [],
                pfFullWage: false,
                unmapped: [],
                preview: preview(c, { earnings: [], deductions: [], pfFullWage: false }),
              }
            : null,
      documents: {
        ...documentsView(c, user, pre),
        expiries: docs?.expiries ?? {},
        details: idView
          ? Object.fromEntries(Object.entries(docs?.details ?? {}).map(([k, v]) => [k, shown(v)!]))
          : null,
        notifyEmployee: docs?.notifyEmployee ?? true,
        reminderDays: docs?.reminderDays ?? [90, 60, 30, 7],
        reminderTo: docs?.reminderTo ?? ['Employee', 'HR'],
      },
      assets: { flags: d.assets?.flags ?? ['Laptop', 'Access card'] },
      joiningForm: jf
        ? {
            status: jf.status,
            dueDate: dayOf(jf.dueDate),
            lastDay: dayOf(jf.lastDay),
            linkWorks: linkOpen(
              { status: jf.status, lastDay: dayOf(jf.lastDay) },
              c.status,
              todayIn(c.location.timezone),
            ),
            sentAt: jf.sentAt.toISOString(),
            sentBy: person(jf.sentBy)!,
            openedAt: jf.openedAt?.toISOString() ?? null,
            savedAt: jf.savedAt?.toISOString() ?? null,
            submittedAt: jf.submittedAt?.toISOString() ?? null,
            importedAt: jf.importedAt?.toISOString() ?? null,
            revokedAt: jf.revokedAt?.toISOString() ?? null,
          }
        : null,
      history: c.events.map((e) => ({
        id: e.id,
        at: e.at.toISOString(),
        by: e.actorLabel,
        action: e.action,
        note: e.note,
      })),
      viewer: {
        editIdentityBank: may(PERMISSIONS.employee.identityBank, 'edit'),
        editSalary: may(PERMISSIONS.employee.salary, 'edit'),
        edit: editable,
        discard: c.status === 'DRAFT' && mayDiscard(c, user),
        submit: c.status === 'DRAFT' && hasPermission(user.permissions, PERMISSIONS.employee.onboarding, 'add'),
        resubmit: c.status === 'SENT_BACK' && may(PERMISSIONS.employee.onboarding, 'edit'),
        decide:
          c.status === 'PENDING_APPROVAL' &&
          may(PERMISSIONS.employee.onboarding, 'edit') &&
          c.submittedById !== user.employeeId,
        approve:
          c.status === 'PENDING_APPROVAL' &&
          may(PERMISSIONS.employee.onboarding, 'edit') &&
          c.submittedById !== user.employeeId &&
          !editorsOf(c.events).has(user.employeeId),
        sendJoiningForm: editable && may(PERMISSIONS.employee.identityBank, 'view') && jf?.status !== 'SUBMITTED',
        importJoiningForm: editable && may(PERMISSIONS.employee.identityBank, 'edit') && jf?.status === 'SUBMITTED',
      },
      createdAt: c.createdAt.toISOString(),
    };
  }
}

const person = (x: { id: string; employeeCode: string; fullName: string } | null) =>
  x ? { id: x.id, employeeCode: x.employeeCode, name: x.fullName } : null;

function row(
  c: Pick<
    CaseRecord,
    'id' | 'code' | 'status' | 'step' | 'name' | 'joiningDate' | 'locationId' | 'offer' | 'createdBy' | 'updatedAt'
  > & { joiningForm: { status: FormStatus } | null },
): OnboardingRowResponse {
  return {
    id: c.id,
    code: c.code,
    status: c.status,
    step: c.step,
    progress: progressOf(c.step),
    name: c.name,
    locationId: c.locationId,
    joiningDate: c.joiningDate?.toISOString().slice(0, 10) ?? null,
    offer: c.offer ? { id: c.offer.id, code: c.offer.code } : null,
    createdBy: { id: c.createdBy.id, employeeCode: c.createdBy.employeeCode, name: c.createdBy.fullName },
    updatedAt: c.updatedAt.toISOString(),
    joiningFormStatus: c.joiningForm?.status ?? null,
  };
}

function preview(
  c: CaseRecord,
  s: {
    earnings: { label: string; amount: string }[];
    deductions: { label: string; amount: string }[];
    pfFullWage: boolean;
  },
) {
  const d = c.draft as Draft;
  const nationality = d.personal?.nationality === 'Other' ? d.personal?.nationalityOther : d.personal?.nationality;
  return statutoryPreview(c.location.template as Template, s.earnings, s.deductions, {
    pfOnFullWage: s.pfFullWage,
    uaeNational: nationality === 'UAE',
  });
}

/** Accepted offers cross every job, so they need Offers → View and full hiring access (Jobs and Requisitions →
    View): someone limited to their own jobs (BR-HIR-022) must not see or start other jobs' offers. */
function assertOffers(user: AuthUser) {
  if (!hasPermission(user.permissions, PERMISSIONS.hiring.offers) || !hasFullHiringAccess(user)) {
    throw forbidden(
      'onboarding.offers_required',
      'Accepted offers need Offers → View and full hiring access (Jobs and Requisitions → View)',
    );
  }
}

/** Whether a section's filled-in values differ (empty values ignored). */
function differs(a: object | undefined, b: object | undefined) {
  const filled = (o: object | undefined) =>
    JSON.stringify(Object.entries(o ?? {}).filter(([, v]) => v !== undefined && v !== ''));
  return filled(a) !== filled(b);
}

function assertSection(s: Section, user: AuthUser, action: 'view' | 'edit') {
  const need = SENSITIVE[s];
  if (!need) return;
  const feature = need === 'identityBank' ? PERMISSIONS.employee.identityBank : PERMISSIONS.employee.salary;
  if (!hasPermission(user.permissions, feature, action)) {
    const what = need === 'identityBank' ? 'Identity & bank' : 'Salary';
    throw forbidden(
      `onboarding.${need === 'identityBank' ? 'identity_bank' : 'salary'}_required`,
      `${what} → ${action === 'edit' ? 'Edit' : 'View'} is needed for this step`,
    );
  }
}

function mayDiscard(c: Pick<CaseRecord, 'createdById'>, user: AuthUser) {
  return (
    hasPermission(user.permissions, PERMISSIONS.employee.onboarding, 'delete') ||
    (c.createdById === user.employeeId && hasPermission(user.permissions, PERMISSIONS.employee.onboarding, 'edit'))
  );
}

function stale(c: Pick<CaseRecord, 'updatedAt'>, read: string) {
  if (c.updatedAt.getTime() !== new Date(read).getTime()) {
    throw conflict('onboarding.changed', 'This onboarding was changed by someone else. Reload it.');
  }
}

/** Trimmed copies of the text fields sent (undefined left out). */
function clean<T extends object>(o: T): T {
  return Object.fromEntries(
    Object.entries(o)
      .filter(([, v]) => typeof v === 'string')
      .map(([k, v]) => [k, (v as string).trim()]),
  ) as T;
}

function checkDocMap(m: Record<string, unknown>, value?: RegExp) {
  const entries = Object.entries(m);
  const bad =
    entries.length > DOC_ENTRIES ||
    entries.some(
      ([k, v]) =>
        k.length > DOC_KEY ||
        RESERVED_KEYS.has(k) ||
        typeof v !== 'string' ||
        v.length > DOC_TEXT ||
        (value && v !== '' && !value.test(v)),
    );
  if (bad) {
    throw new AppError(
      'onboarding.invalid_documents',
      `Documents: at most ${DOC_ENTRIES} entries, names up to ${DOC_KEY} characters, text values (dates YYYY-MM-DD)`,
    );
  }
}
