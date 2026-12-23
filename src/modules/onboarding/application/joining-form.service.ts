import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { actorOf, type AuditActor } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import {
  checkUpload,
  ModuleFilesService,
  type MultipartUpload,
} from '../../../core/files/application/module-files.service.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import type { Env } from '../../../config/env.js';
import { FieldCipher } from '../../../shared/crypto/field-cipher.js';
import { AppError, conflict, forbidden, notFound } from '../../../shared/errors/app-error.js';
import { hashLinkToken, looksLikeLinkToken, newLinkToken } from '../../../shared/security/link-token.js';
import { dayOf, todayIn } from '../../../shared/time/calendar-day.js';
import { EmployeesOnboardingWriter } from '../../employees/employees.public.js';
import { HiringHandoffService } from '../../hiring/hiring.public.js';
import { CompaniesService, LocationsService } from '../../org/org.public.js';
import type { OnboardingVersionDto } from '../api/dto/onboarding.dto.js';
import type { SaveJoiningFormDto, SendJoiningFormDto } from '../api/dto/joining-form.dto.js';
import type {
  JoinerDocumentSlotResponse,
  JoiningFormDocumentsResponse,
  JoiningFormLinkResponse,
  JoiningFormPageResponse,
} from '../api/dto/joining-form.response.js';
import type { OnboardingResponse } from '../api/dto/onboarding.response.js';
import {
  assertImportable,
  assertJoinerCanEdit,
  assertNewLinkAllowed,
  assertRevocable,
  checkDueDate,
  documentReceived,
  importedSections,
  importIntoDraft,
  isJoinerFile,
  JOINER_FILE_TYPES,
  JOINER_REQUIRED_SLOT,
  joinerDocumentProblems,
  joinerProblems,
  joinerSlot,
  joinerSlots,
  joiningReadyList,
  lastDayOf,
  linkOpen,
  withLocalPhones,
  type JoinerBank,
  type JoinerContext,
  type JoinerIdentity,
  type JoiningAnswers,
} from '../domain/joining-form.js';
import { isImage } from '../domain/documents.js';
import {
  assertEditable,
  BANK_SECRETS,
  IDENTITY_SECRETS,
  mergeSecrets,
  nameOf,
  type Draft,
  type Template,
} from '../domain/onboarding-draft.js';
import {
  JoiningFormsRepository,
  type LinkRecord,
  type LockedForm,
} from '../infrastructure/joining-forms.repository.js';
import { OnboardingRepository, type CaseRecord } from '../infrastructure/onboarding.repository.js';
import { OnboardingService } from './onboarding.service.js';

/* The joining form (O2; spec onboarding-offboarding.md, BR-ONB-002/003/004/022/023; decided 2026-12-22).
   HR (Onboarding → Edit, on a case still being filled in) makes a private link; the joiner opens it without signing in
   and fills in their own details; HR copies the submitted answers into the case (import, which also needs Identity &
   bank → Edit). The link is a 256-bit token in the X-Joining-Token header — only its SHA-256 is stored, so the link is
   shown once; a new link replaces the old one and keeps the answers. Every invalid link — unknown, replaced, stopped,
   past its last day, or the case submitted, approved or discarded — is the same 404. Every joiner write locks the form
   row and re-checks the link under the lock; it is audited with the IP as "Joiner (joining form)", by section name
   only. Secrets are sealed with FieldCipher like the wizard's and never sent back to the page, not even masked.
   BR-ONB-025: the joiner attaches their own papers straight into the case's document slots (`joinerSlots`) through
   core/files — PDF, PNG or JPG, never downloaded from the link; HR sees them in the case's documents at once. */

const JOINER: AuditActor = { id: null, label: 'Joiner (joining form)' };

const invalid = () =>
  new AppError(
    'joining_form.invalid',
    'This joining form link is not valid. It may have been replaced by a newer one, closed or mistyped — please contact the HR team.',
    404,
  );

/** The page the joiner opens (frontend route app/onboarding/form/[token]). */
export const joiningFormUrl = (appOrigin: string, token: string): string =>
  `${new URL(appOrigin).origin}/onboarding/form/${token}`;

type Sections = Pick<
  SaveJoiningFormDto,
  'personal' | 'identity' | 'bank' | 'emergency' | 'education' | 'experience' | 'family'
>;
const SECTION_KEYS = ['personal', 'identity', 'bank', 'emergency', 'education', 'experience', 'family'] as const;

@Injectable()
export class JoiningFormService {
  constructor(
    private readonly forms: JoiningFormsRepository,
    private readonly cases: OnboardingRepository,
    private readonly onboarding: OnboardingService,
    private readonly locations: LocationsService,
    private readonly companies: CompaniesService,
    private readonly hiring: HiringHandoffService,
    private readonly employees: EmployeesOnboardingWriter,
    private readonly cipher: FieldCipher,
    private readonly config: ConfigService<Env, true>,
    private readonly files: ModuleFilesService,
  ) {}

  /* ------------------------------------------------------------------------------------------------ HR */

  /** BR-ONB-002/004: the link, or a new one (the old stops working; the answers stay). Returned only here. */
  async makeLink(id: string, dto: SendJoiningFormDto, user: AuthUser): Promise<JoiningFormLinkResponse> {
    // Whoever holds the link sees the joiner's identity and bank answers (all but the numbers) on its page — so making
    // one needs what reading them in the case needs (security check 2026-12-22).
    if (!hasPermission(user.permissions, PERMISSIONS.employee.identityBank, 'view')) {
      throw forbidden(
        'onboarding.identity_bank_required',
        'Identity & bank → View is needed to send the joining form: its page shows the joiner’s identity and bank details',
      );
    }
    const c = await this.found(id);
    assertEditable(c.status);
    assertNewLinkAllowed(c.joiningForm?.status ?? null);
    // BR-ONB-024: the email goes to the candidate on file in hiring — a case started by hand has none.
    if (dto.email && !c.offerId) {
      throw new AppError(
        'joining_form.email_needs_offer',
        'Only a case started from an accepted offer can email the joining form. Copy the link and share it instead.',
      );
    }
    const loc = await this.locations.get(c.locationId);
    const joining = c.joiningDate ? dayOf(c.joiningDate) : null;
    checkDueDate(dto.dueDate, todayIn(loc.timezone), joining);
    const token = newLinkToken();
    const actor = actorOf(user);
    await this.forms.makeLink(
      c.id,
      {
        tokenHash: hashLinkToken(token),
        dueDate: dto.dueDate,
        lastDay: lastDayOf(dto.dueDate, joining),
        seed: seedOf(c),
      },
      actor,
    );
    const linkUrl = joiningFormUrl(this.config.get('APP_ORIGIN', { infer: true }), token);
    // After the link's transaction, like every hiring email: it never fails the link (null → HR copies it). A new
    // email skips a waiting one first; a new link without one still skips it — it carries the old, dead link.
    const mail =
      dto.email && c.offerId
        ? await this.hiring.joiningFormMail(
            c.offerId,
            { link: linkUrl, dueDate: dto.dueDate, documents: joiningReadyList(loc.template as Template) },
            actor,
          )
        : null;
    if (!dto.email && c.offerId && c.joiningForm) await this.hiring.joiningFormClosed(c.offerId, actor);
    return {
      linkUrl,
      onboarding: await this.onboarding.get(id, user),
      mail: mail && { id: mail.id, key: 'JOINING_FORM', status: mail.status, missing: mail.missing },
    };
  }

  /** Stop a link that still works (sent to the wrong address, say). The answers stay for a new link. */
  async revoke(id: string, user: AuthUser): Promise<OnboardingResponse> {
    const c = await this.found(id);
    assertEditable(c.status);
    assertRevocable(c.joiningForm?.status ?? null);
    const actor = actorOf(user);
    await this.forms.revoke(id, actor);
    // BR-ONB-024: a joining email still waiting would carry the stopped link.
    if (c.offerId) await this.hiring.joiningFormClosed(c.offerId, actor);
    return this.onboarding.get(id, user);
  }

  /** BR-ONB-023: fill the case from the submitted answers — what the joiner gave replaces the case's values, what they
      left empty keeps them; employment, salary and documents never change. Guarded by `updatedAt` like a save, and it
      counts as editing for BR-ONB-014 (the importer does not approve the case). */
  async importInto(id: string, dto: OnboardingVersionDto, user: AuthUser): Promise<OnboardingResponse> {
    const c = await this.found(id);
    assertEditable(c.status);
    if (c.updatedAt.getTime() !== new Date(dto.updatedAt).getTime()) {
      throw conflict('onboarding.changed', 'This onboarding was changed by someone else. Reload it.');
    }
    assertImportable(c.joiningForm?.status ?? null);
    // The joiner's answers always hold identity and bank details (required at submit).
    if (!hasPermission(user.permissions, PERMISSIONS.employee.identityBank, 'edit')) {
      throw forbidden(
        'onboarding.identity_bank_required',
        'Identity & bank → Edit is needed to fill the case from the joining form',
      );
    }
    const template = c.location.template as Template;
    await this.forms.importInto(
      { id: c.id, updatedAt: c.updatedAt },
      (answers) => {
        const draft = importIntoDraft(c.draft as Draft, answers);
        return { draft, name: nameOf(draft.personal, template) ?? c.name, sections: importedSections(answers) };
      },
      actorOf(user),
    );
    return this.onboarding.get(id, user);
  }

  /* ------------------------------------------------------------------------------------------------ the joiner */

  /** The page. Every open is audited with the IP; the first moves SENT to OPENED (HR sees "opened"). */
  async open(token: unknown, ip?: string): Promise<JoiningFormPageResponse> {
    const { r } = await this.byToken(token);
    await this.forms.recordOpened(r, JOINER, ip);
    return this.page(r);
  }

  /** Save sections (lenient — checked at submit). Each section sent replaces the saved one; a secret left out keeps
      its value, "" clears it. */
  async save(token: unknown, dto: SaveJoiningFormDto, ip?: string): Promise<void> {
    const link = await this.byToken(token);
    assertJoinerCanEdit(link.r.status);
    const sections: string[] = SECTION_KEYS.filter((k) => dto[k] !== undefined);
    if (dto.declared !== undefined) sections.push('declared');
    if (!sections.length) return;
    await this.forms.saveAnswers(
      link.r.id,
      (f) => {
        stillOpen(f, link);
        return { answers: this.merged(f.answers, dto), sections };
      },
      JOINER,
      ip,
    );
  }

  /** D7 / BR-ONB-022: send the form. Sections in the body are saved first (kept even when the submit is refused);
      then every answer is checked — 400 joining_form.incomplete lists the problems by field. */
  async submit(token: unknown, dto: SaveJoiningFormDto, ip?: string): Promise<void> {
    await this.save(token, dto, ip);
    const link = await this.byToken(token);
    assertJoinerCanEdit(link.r.status);
    const loc = link.r.onboarding.location;
    const ctx: JoinerContext = {
      template: loc.template as Template,
      phoneDigits: loc.phoneDigits,
      phoneCode: loc.phoneCode.replace(/^\+/, ''),
      today: link.today,
      ibanOk: (iban) => this.employees.ibanOk(iban),
    };
    await this.forms.submit(
      link.r.id,
      (f, slots) => {
        stillOpen(f, link);
        const problems = [
          ...joinerProblems(this.revealed(f.answers), ctx),
          ...joinerDocumentProblems(slots, ctx.template),
        ];
        if (problems.length) {
          throw new AppError(
            'joining_form.incomplete',
            'Some answers need attention before the form can be sent',
            400,
            {
              problems,
            },
          );
        }
        return withLocalPhones(f.answers, ctx);
      },
      JOINER,
      ip,
    );
  }

  /** BR-ONB-025: a file into one of the joiner's slots — empty, or holding a file they gave earlier (replaced). PDF, PNG
      or JPG up to 10 MB (photos PNG or JPG); a slot HR filled is 409 joining_form.document_received. Not scanned while
      no scanner runs, like the pre-offer documents (docs/files.md). Audited with the IP, never the file's name. */
  async uploadDocument(
    token: unknown,
    slotKey: string,
    upload: MultipartUpload | undefined,
    ip?: string,
  ): Promise<JoiningFormDocumentsResponse> {
    const link = await this.byToken(token);
    assertJoinerCanEdit(link.r.status);
    const slot = this.joinerSlotOf(link.r, slotKey);
    // Refused before the bytes are stored; checked again under the locks.
    const held = link.r.onboarding.documents.find((d) => d.slot === slot.slot);
    if (held && !isJoinerFile(held.file)) throw documentReceived();
    const checked = checkUpload(upload, JOINER_FILE_TYPES);
    if (slot.imageOnly && !isImage(checked.contentType)) {
      throw new AppError('onboarding.photo_type', `${slot.label} must be a PNG or JPG picture`);
    }
    const ctx = { actor: JOINER, ip };
    const pending = await this.files.put(checked);
    try {
      await this.forms.attachJoinerDocument(
        link.r.id,
        slot,
        (f) => stillOpen(f, link),
        (tx, ownerEmployeeId) =>
          this.files.record(tx, pending, { purpose: 'ONBOARDING_DOCUMENT', ownerEmployeeId, uploadedById: null }, ctx),
        (tx, file) => this.files.remove(tx, file, ctx),
        JOINER,
        ip,
      );
    } catch (error) {
      await this.files.abandon(pending);
      throw error;
    }
    return this.documentsNow(token);
  }

  /** BR-ONB-025: the joiner takes back a file they gave (the row, then the bytes). 404 document.not_found when the slot
      is empty; 409 joining_form.document_received when HR filled it. */
  async removeDocument(token: unknown, slotKey: string, ip?: string): Promise<JoiningFormDocumentsResponse> {
    const link = await this.byToken(token);
    assertJoinerCanEdit(link.r.status);
    const slot = this.joinerSlotOf(link.r, slotKey);
    await this.forms.detachJoinerDocument(
      link.r.id,
      slot,
      (f) => stillOpen(f, link),
      (tx, file) => this.files.remove(tx, file, { actor: JOINER, ip }),
      JOINER,
      ip,
    );
    return this.documentsNow(token);
  }

  /** Before an upload's body is read (JoiningLinkGuard): a working link the joiner may still change, or the same 404. */
  async assertLinkEditable(token: unknown): Promise<void> {
    assertJoinerCanEdit((await this.byToken(token)).r.status);
  }

  /* ------------------------------------------------------------------------------------------------ helpers */

  /** One of the joiner's slots for the case's location; anything else is 404 document.not_found. */
  private joinerSlotOf(r: LinkRecord, key: string) {
    const slot = joinerSlot(r.onboarding.location.template as Template, key);
    if (!slot) throw notFound('document');
    return slot;
  }

  private async documentsNow(token: unknown): Promise<JoiningFormDocumentsResponse> {
    return { documents: joinerDocuments((await this.byToken(token)).r) };
  }

  /** The form behind a token — or the same 404 for anything that is not a working link. */
  private async byToken(token: unknown): Promise<{ r: LinkRecord; hash: string; today: string }> {
    if (!looksLikeLinkToken(token)) throw invalid();
    const hash = hashLinkToken(token);
    const r = await this.forms.byTokenHash(hash);
    if (!r) throw invalid();
    const today = todayIn(r.onboarding.location.timezone);
    if (!linkOpen({ status: r.status, lastDay: dayOf(r.lastDay) }, r.onboarding.status, today)) throw invalid();
    return { r, hash, today };
  }

  private async page(r: LinkRecord): Promise<JoiningFormPageResponse> {
    const c = r.onboarding;
    const draft = c.draft as Draft;
    const submitted = r.status === 'SUBMITTED';
    // After submit the page only thanks the joiner: the answers are not sent back.
    const a: JoiningAnswers = submitted ? {} : (r.answers as JoiningAnswers);
    const without = <T extends object>(s: T | undefined, secrets: readonly string[]) =>
      Object.fromEntries(Object.entries(s ?? {}).filter(([k]) => !secrets.includes(k))) as T;
    return {
      status: submitted ? 'SUBMITTED' : 'OPEN',
      name: c.name,
      company: await this.companyName(draft.employment?.companyId),
      jobTitle: c.offerId ? ((await this.hiring.offer(c.offerId))?.jobTitle ?? null) : null,
      joiningDate: c.joiningDate ? dayOf(c.joiningDate) : null,
      dueDate: dayOf(r.dueDate),
      location: {
        name: c.location.name,
        template: c.location.template as Template,
        phoneCode: c.location.phoneCode,
        phoneDigits: c.location.phoneDigits,
      },
      answers: {
        personal: { ...a.personal },
        identity: without(a.identity, IDENTITY_SECRETS),
        bank: without(a.bank, BANK_SECRETS),
        emergency: a.emergency ?? [],
        education: a.education ?? [],
        experience: a.experience ?? [],
        family: a.family ?? [],
        declared: a.declared === true,
      },
      documents: submitted ? [] : joinerDocuments(r),
      saved: {
        passportNumber: !!a.identity?.passportNumber,
        emiratesId: !!a.identity?.emiratesId,
        aadhaar: !!a.identity?.aadhaar,
        pan: !!a.identity?.pan,
        accountNumber: !!a.bank?.accountNumber,
        uan: !!a.bank?.uan,
      },
      submittedAt: r.submittedAt?.toISOString() ?? null,
    };
  }

  private async companyName(companyId: string | undefined): Promise<string | null> {
    if (!companyId) return null;
    try {
      return (await this.companies.get(companyId)).name;
    } catch (e) {
      if (e instanceof AppError && e.status === 404) return null;
      throw e;
    }
  }

  /** The saved answers with the sections sent applied (secrets sealed). */
  private merged(stored: JoiningAnswers, dto: SaveJoiningFormDto): JoiningAnswers {
    const seal = (plain: string) => this.cipher.encrypt(plain);
    const out: JoiningAnswers = structuredClone(stored);
    const s: Sections = dto;
    if (s.personal) out.personal = clean(s.personal);
    if (s.identity) {
      out.identity = mergeSecrets(stored.identity, clean(s.identity) as JoinerIdentity, IDENTITY_SECRETS, seal);
    }
    if (s.bank) out.bank = mergeSecrets(stored.bank, clean(s.bank) as JoinerBank, BANK_SECRETS, seal);
    if (s.emergency) out.emergency = s.emergency.map((r) => ({ ...r }));
    if (s.education) out.education = s.education.map((r) => ({ ...r }));
    if (s.experience) out.experience = s.experience.map((r) => ({ ...r }));
    if (s.family) out.family = s.family.map((r) => ({ ...r }));
    if (dto.declared !== undefined) out.declared = dto.declared;
    return out;
  }

  /** The answers with their secrets opened — in memory, for the checks only. */
  private revealed(a: JoiningAnswers): JoiningAnswers {
    const open = <T extends Record<string, string | undefined>>(s: T | undefined, secrets: readonly string[]) => {
      const o: Record<string, string | undefined> = { ...s };
      for (const k of secrets) if (o[k]) o[k] = this.cipher.decrypt(o[k]);
      return o as T;
    };
    return { ...a, identity: open(a.identity, IDENTITY_SECRETS), bank: open(a.bank, BANK_SECRETS) };
  }

  private async found(id: string): Promise<CaseRecord> {
    const c = await this.cases.find(id);
    if (!c) throw notFound('onboarding');
    return c;
  }
}

/** BR-ONB-025: the joiner's slots — empty, theirs (name and size), or received (HR's or a pre-offer file: no details). */
function joinerDocuments(r: LinkRecord): JoinerDocumentSlotResponse[] {
  const held = new Map(r.onboarding.documents.map((d) => [d.slot, d.file]));
  return joinerSlots(r.onboarding.location.template as Template).map((s) => {
    const file = held.get(s.slot);
    const own = !!file && isJoinerFile(file);
    return {
      slot: s.slot,
      label: s.label,
      required: s.slot === JOINER_REQUIRED_SLOT,
      imageOnly: s.imageOnly,
      state: !file ? 'EMPTY' : own ? 'UPLOADED' : 'RECEIVED',
      file: own
        ? {
            fileName: file.originalName,
            contentType: file.contentType,
            sizeBytes: file.sizeBytes,
            uploadedAt: file.createdAt.toISOString(),
          }
        : null,
    };
  });
}

/** Under the form's row lock: still the same link (not replaced meanwhile), still working, not yet submitted. */
function stillOpen(f: LockedForm, link: { hash: string; today: string }) {
  if (f.tokenHash !== link.hash || !linkOpen(f, f.caseStatus, link.today)) throw invalid();
  assertJoinerCanEdit(f.status);
}

/** A new form starts with the name and contact details the case already holds (from the offer, or typed by HR). */
function seedOf(c: CaseRecord): JoiningAnswers {
  const p = (c.draft as Draft).personal ?? {};
  const personal = Object.fromEntries(
    (['firstName', 'middleName', 'lastName', 'personalMobile', 'personalEmail'] as const)
      .map((k) => [k, p[k]?.trim()] as const)
      .filter(([, v]) => !!v),
  );
  return Object.keys(personal).length ? { personal } : {};
}

/** Trimmed copies of the text fields sent (undefined left out). */
function clean<T extends object>(o: T): T {
  return Object.fromEntries(
    Object.entries(o)
      .filter(([, v]) => typeof v === 'string')
      .map(([k, v]) => [k, (v as string).trim()]),
  ) as T;
}
