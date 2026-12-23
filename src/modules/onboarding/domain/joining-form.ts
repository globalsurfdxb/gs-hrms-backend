/* The joiner's own form (O2; spec onboarding-offboarding.md §3–5, BR-ONB-002/003/004/022/023, decisions D7/D9 and the
   O2 choices of 2026-12-22). HR makes a private link; the new joiner fills in their personal, identity, bank,
   emergency, education, experience and family details without signing in; HR copies the submitted answers into the
   case (import). Pure — no Nest, no Prisma; encryption and the IBAN check are passed in.

   - BR-ONB-002: one form per case. A new link replaces the old one (only the hash is kept, so a link is shown once)
     and keeps the answers.
   - BR-ONB-003: the link works while the form is SENT, OPENED or SUBMITTED (read-only), the case is still being
     filled in (DRAFT / SENT_BACK) and the work location's day is on or before `lastDay`.
   - BR-ONB-004: due date today or later, never after the joining date. D9: last day = due date + 7, at most the
     joining date.
   - D7: the joiner's own required fields — the frontend joining form's set (stricter than the wizard's).
   - BR-ONB-025: the joiner attaches their own papers into the case's document slots (`joinerSlots`); a file they gave
     is theirs to replace or remove until they submit, anything HR put in a slot is "received". */

import { AppError, conflict } from '../../../shared/errors/app-error.js';
import { ageOn, MIN_AGE } from './submit.rules.js';
import type { CaseStatus, Draft, Template } from './onboarding-draft.js';
import { slotsFor, type DocumentSlot } from './documents.js';

export type FormStatus = 'SENT' | 'OPENED' | 'SUBMITTED' | 'REVOKED';
type Text = string | undefined;

export const JOINER_PERSONAL = [
  'firstName',
  'middleName',
  'lastName',
  'personalMobile',
  'personalEmail',
  'dob',
  'nationality',
  'nationalityOther',
  'gender',
  'maritalStatus',
  'bloodGroup',
  'currentAddress',
  'permanentAddress',
] as const;
export const JOINER_IDENTITY = [
  'passportName',
  'passportNumber',
  'passportExpiry',
  'emiratesId',
  'aadhaarName',
  'aadhaar',
  'panName',
  'pan',
] as const;
export const JOINER_BANK = [
  'bankName',
  'accountName',
  'accountNumber',
  'branchCode',
  'branchName',
  'pfEnrolled',
  'uan',
  'uanMobile',
] as const;

export type JoinerPersonal = Partial<Record<(typeof JOINER_PERSONAL)[number], Text>>;
export type JoinerIdentity = Partial<Record<(typeof JOINER_IDENTITY)[number], Text>>;
export type JoinerBank = Partial<Record<(typeof JOINER_BANK)[number], Text>>;
export type EmergencyRow = { group: string; name: string; relationship: string; mobile: string };
export type EducationRow = NonNullable<Draft['education']>[number];
export type ExperienceRow = NonNullable<Draft['experience']>['rows'][number];
export type FamilyRow = NonNullable<Draft['family']>[number];

/** The joiner's answers, as stored (identity and bank numbers sealed) or revealed in memory for the checks. */
export interface JoiningAnswers {
  personal?: JoinerPersonal;
  identity?: JoinerIdentity;
  bank?: JoinerBank;
  emergency?: EmergencyRow[];
  education?: EducationRow[];
  experience?: ExperienceRow[];
  family?: FamilyRow[];
  /** "The details are correct" (the last step). */
  declared?: boolean;
}

export const LINK_DAYS_AFTER_DUE = 7;
const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** BR-ONB-004: the "complete by" day — today or later, not after the joining date (a case with no joining date yet has
    no upper bound). */
export function checkDueDate(due: string, today: string, joiningDate: string | null): void {
  if (!DAY.test(due) || due < today) {
    throw new AppError('joining_form.due_date', 'The complete-by date must be today or later');
  }
  if (joiningDate && due > joiningDate) {
    throw new AppError(
      'joining_form.due_date',
      `The complete-by date cannot be after the joining date (${joiningDate})`,
    );
  }
}

/** D9: the link works until the due date + 7 days, at most until the joining date (never before the due date). */
export function lastDayOf(due: string, joiningDate: string | null): string {
  const latest = addDays(due, LINK_DAYS_AFTER_DUE);
  if (!joiningDate) return latest;
  return joiningDate < latest ? (joiningDate < due ? due : joiningDate) : latest;
}

/** BR-ONB-024: `{{onboarding.documents}}` in the joining form email — what to have at hand for the form: the details
    it asks for, the photo it needs and the papers it takes (BR-ONB-025). */
export function joiningReadyList(template: Template): string {
  const lines =
    template === 'INDIA'
      ? [
          'Your PAN card and Aadhaar card (the numbers, and your name as printed on each)',
          'Your passport, if you have one (number and expiry date)',
          'Your bank account details: account number, IFSC code and branch',
          'Your UAN, if you are already enrolled in PF',
          'Two emergency contacts (name, relationship and mobile number)',
          'Where you studied and the companies you worked for, with the dates',
          'A passport size photo (JPG or PNG)',
          'Scans or clear photos of your papers to attach: Aadhaar card (both sides), PAN card, passport (front and back page), bank passbook or statement, highest educational certificate (PDF, JPG or PNG, up to 10 MB each)',
        ]
      : [
          'Your passport (number and expiry date), and your Emirates ID if you have one',
          'Your bank account details: bank name and IBAN',
          'Two emergency contacts (name, relationship and mobile number)',
          'Where you studied and the companies you worked for, with the dates',
          'A passport size photo (JPG or PNG)',
          'Scans or clear photos of your papers to attach: passport (photo page and last page), Emirates ID, residence visa, educational certificate, medical insurance card (PDF, JPG or PNG, up to 10 MB each)',
        ];
  return lines.map((l) => `- ${l}`).join('\n');
}

/** BR-ONB-003: whether the link opens at all (one 404 for every other case). */
export function linkOpen(
  form: { status: FormStatus; lastDay: string },
  caseStatus: CaseStatus,
  today: string,
): boolean {
  if (form.status === 'REVOKED') return false;
  if (caseStatus !== 'DRAFT' && caseStatus !== 'SENT_BACK') return false;
  return today <= form.lastDay;
}

/** The joiner may change their answers until they submit. */
export function assertJoinerCanEdit(status: FormStatus): void {
  if (status === 'SUBMITTED') {
    throw conflict(
      'joining_form.submitted',
      'This form was already submitted. Contact the HR team to change anything.',
    );
  }
}

/** HR: a new link for a form the joiner has not submitted yet (a submitted one is imported instead). */
export function assertNewLinkAllowed(status: FormStatus | null): void {
  if (status === 'SUBMITTED') {
    throw conflict(
      'joining_form.submitted',
      'The joiner has already submitted this form. Fill the case from it, or correct the details in the wizard.',
    );
  }
}

/** HR: import needs the joiner's submitted answers. */
export function assertImportable(status: FormStatus | null): void {
  if (status !== 'SUBMITTED') {
    throw conflict('joining_form.not_submitted', 'The joiner has not submitted the form yet');
  }
}

/** HR: stop a link that is still working. */
export function assertRevocable(status: FormStatus | null): void {
  if (status !== 'SENT' && status !== 'OPENED') {
    throw conflict('joining_form.not_open', 'There is no open joining form link to stop');
  }
}

/* ------------------------------------------------------------------------------------------------ the joiner's checks */

export interface JoinerProblem {
  /** Path in the answers, e.g. `personal.dob`, `bank.accountNumber`, `emergency.0.mobile`. */
  field: string;
  message: string;
}

export interface JoinerContext {
  template: Template;
  /** Local digits of the location's phone numbers (UAE 9, India 10). */
  phoneDigits: number;
  /** The location's phone code without the plus, e.g. `971`. */
  phoneCode: string;
  /** YYYY-MM-DD in the location's timezone. */
  today: string;
  /** UAE IBAN check (AE + 21 digits, mod-97) — the employees module's rule. */
  ibanOk: (iban: string) => boolean;
}

const NAME_DIGIT = /\d/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSPORT = /^[A-Za-z0-9]{6,9}$/;
const EMIRATES_ID = /^784-\d{4}-\d{7}-\d$/;
const AADHAAR = /^\d{12}$/;
const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;
const UAN = /^\d{12}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const INDIA_ACCOUNT = /^\d{9,18}$/;
const PHONE_TEXT = /^[+\d][\d\s\-()]*$/;
const INTERNATIONAL = /^(?=(?:\D*\d){7,15}\D*$)[+\d][\d\s\-()]*$/;

/** A mobile typed with or without the country code or a leading 0, as the location's local digits ("" when it is
    not one). */
export function localDigits(raw: string, ctx: Pick<JoinerContext, 'phoneDigits' | 'phoneCode'>): string {
  if (!PHONE_TEXT.test(raw.trim())) return '';
  let x = raw.replace(/\D/g, '');
  if (x.length > ctx.phoneDigits && x.startsWith(ctx.phoneCode)) x = x.slice(ctx.phoneCode.length);
  if (x.length === ctx.phoneDigits + 1 && x.startsWith('0')) x = x.slice(1);
  return x.length === ctx.phoneDigits ? x : '';
}

const squash = (v: string) => v.replace(/\s/g, '').toUpperCase();
const filled = (r: object, ignore: string[] = []) =>
  Object.entries(r).some(([k, v]) => !ignore.includes(k) && String(v ?? '').trim() !== '');

/** D7: what the joiner must give before the form is sent — the frontend joining form's rules (secrets revealed). */
export function joinerProblems(a: JoiningAnswers, ctx: JoinerContext): JoinerProblem[] {
  const out: JoinerProblem[] = [];
  const add = (field: string, message: string) => out.push({ field, message });
  const has = (v: Text) => !!v?.trim();
  const india = ctx.template === 'INDIA';
  const p = a.personal ?? {};
  const id = a.identity ?? {};
  const b = a.bank ?? {};
  const mobileMsg = `Enter a valid ${ctx.phoneDigits}-digit mobile number, with or without +${ctx.phoneCode}`;
  const local = (v: string) => localDigits(v, ctx);

  // About you
  if (india) {
    if (!has(p.firstName)) add('personal.firstName', 'Enter your first name');
    else if (NAME_DIGIT.test(p.firstName!)) add('personal.firstName', 'A name does not contain numbers');
    if (has(p.middleName) && NAME_DIGIT.test(p.middleName!))
      add('personal.middleName', 'A name does not contain numbers');
    if (!has(p.lastName)) add('personal.lastName', 'Enter your last name');
    else if (NAME_DIGIT.test(p.lastName!)) add('personal.lastName', 'A name does not contain numbers');
  }
  if (!has(p.dob)) add('personal.dob', 'Enter your date of birth');
  else if (!DAY.test(p.dob!) || p.dob! > ctx.today) add('personal.dob', 'Your date of birth cannot be in the future');
  else if (ageOn(p.dob!, ctx.today) < MIN_AGE) add('personal.dob', `You must be at least ${MIN_AGE} years old`);
  if (!has(p.gender)) add('personal.gender', 'Choose one');
  if (!has(p.nationality)) add('personal.nationality', 'Choose your nationality');
  else if (p.nationality === 'Other' && !has(p.nationalityOther))
    add('personal.nationalityOther', 'Enter your nationality');
  if (!has(p.personalMobile)) add('personal.personalMobile', 'Enter your mobile number');
  else if (!local(p.personalMobile!)) add('personal.personalMobile', mobileMsg);
  if (!has(p.personalEmail)) add('personal.personalEmail', 'Enter your personal email address');
  else if (!EMAIL.test(p.personalEmail!.trim()))
    add('personal.personalEmail', 'That does not look like an email address');
  if (!has(p.currentAddress)) add('personal.currentAddress', 'Enter your current address');
  else if (p.currentAddress!.trim().length < 8) add('personal.currentAddress', 'Enter the full address');

  // Identity
  if (india) {
    if (!has(id.aadhaarName)) add('identity.aadhaarName', 'Enter your name as printed on the Aadhaar card');
    if (!has(id.aadhaar)) add('identity.aadhaar', 'Enter your Aadhaar number');
    else if (!AADHAAR.test(squash(id.aadhaar!))) add('identity.aadhaar', 'An Aadhaar number has 12 digits');
    if (!has(id.panName)) add('identity.panName', 'Enter your name as printed on the PAN card');
    if (!has(id.pan)) add('identity.pan', 'Enter your PAN');
    else if (!PAN.test(squash(id.pan!))) add('identity.pan', 'A PAN looks like ABCDE1234F');
  } else {
    if (!has(id.passportNumber)) add('identity.passportNumber', 'Enter your passport number');
    if (has(id.emiratesId) && !EMIRATES_ID.test(id.emiratesId!.trim())) {
      add('identity.emiratesId', 'The format is 784-YYYY-NNNNNNN-N');
    }
  }
  if (has(id.passportNumber)) {
    if (!PASSPORT.test(id.passportNumber!.trim()))
      add('identity.passportNumber', 'A passport number has 6 to 9 letters and digits');
    if (!has(id.passportExpiry)) add('identity.passportExpiry', 'Enter the passport expiry date');
  }
  if (has(id.passportExpiry) && (!DAY.test(id.passportExpiry!) || id.passportExpiry! < ctx.today)) {
    add('identity.passportExpiry', 'This passport has expired');
  }

  // Bank
  if (!has(b.bankName)) add('bank.bankName', 'Enter your bank name');
  if (!has(b.accountName)) add('bank.accountName', 'Enter the account holder name');
  if (!has(b.accountNumber)) add('bank.accountNumber', india ? 'Enter your account number' : 'Enter your IBAN');
  else if (india ? !INDIA_ACCOUNT.test(squash(b.accountNumber!)) : !ctx.ibanOk(squash(b.accountNumber!))) {
    add(
      'bank.accountNumber',
      india ? 'An account number has 9 to 18 digits' : 'That IBAN is not valid (AE and 21 digits)',
    );
  }
  if (india) {
    if (!has(b.branchCode)) add('bank.branchCode', 'Enter the IFSC code');
    else if (!IFSC.test(squash(b.branchCode!))) add('bank.branchCode', 'An IFSC code looks like ABCD0123456');
    if (!has(b.branchName)) add('bank.branchName', 'Enter the branch name');
    if (b.pfEnrolled !== 'Yes' && b.pfEnrolled !== 'No') add('bank.pfEnrolled', 'Choose Yes or No');
    if (b.pfEnrolled === 'Yes') {
      if (!has(b.uan)) add('bank.uan', 'Enter your UAN, since you are already enrolled in PF');
      else if (!UAN.test(squash(b.uan!))) add('bank.uan', 'A UAN has 12 digits');
      if (!has(b.uanMobile)) add('bank.uanMobile', 'Enter the mobile number linked to your UAN');
      else if (!local(b.uanMobile!)) add('bank.uanMobile', mobileMsg);
    }
  }

  // Emergency contacts: the first is required; the second only needs to be complete once started.
  const own = has(p.personalMobile) ? local(p.personalMobile!) : '';
  const contacts = a.emergency ?? [];
  [0, 1].forEach((i) => {
    const r = contacts[i] ?? { group: '', name: '', relationship: '', mobile: '' };
    if (i === 1 && !filled(r, ['group'])) return;
    const localOnly = i === 0 || india;
    if (!r.name.trim()) add(`emergency.${i}.name`, 'Enter the contact’s name');
    else if (NAME_DIGIT.test(r.name)) add(`emergency.${i}.name`, 'A name does not contain numbers');
    if (!r.relationship.trim()) add(`emergency.${i}.relationship`, 'Enter how they are related to you');
    if (!r.mobile.trim()) add(`emergency.${i}.mobile`, 'Enter the contact’s mobile number');
    else if (localOnly ? !local(r.mobile) : !INTERNATIONAL.test(r.mobile.trim())) {
      add(
        `emergency.${i}.mobile`,
        localOnly ? mobileMsg : 'Enter a valid mobile number, 7 to 15 digits, with the country code',
      );
    } else if (own && localOnly && local(r.mobile) === own)
      add(`emergency.${i}.mobile`, 'Give a number other than your own');
  });

  // Education, experience and family: optional, but a started row must be complete and sensible.
  const year = Number(ctx.today.slice(0, 4));
  const yearBad = (y: string) => !/^\d{4}$/.test(y) || Number(y) < 1950 || Number(y) > year + 6;
  (a.education ?? []).forEach((r, i) => {
    if (!filled(r)) return;
    if (!r.qualification.trim()) add(`education.${i}.qualification`, 'Enter the qualification');
    if (!r.institution.trim()) add(`education.${i}.institution`, 'Enter the school or university');
    if (r.startYear.trim() && yearBad(r.startYear.trim())) add(`education.${i}.startYear`, 'Enter a 4-digit year');
    if (r.endYear.trim() && yearBad(r.endYear.trim())) add(`education.${i}.endYear`, 'Enter a 4-digit year');
    else if (r.startYear.trim() && r.endYear.trim() && Number(r.endYear) < Number(r.startYear)) {
      add(`education.${i}.endYear`, 'The end year is before the start year');
    }
  });
  (a.experience ?? []).forEach((r, i) => {
    if (!filled(r, ['mode'])) return;
    if (!r.company.trim()) add(`experience.${i}.company`, 'Enter the company name');
    if (!r.title.trim()) add(`experience.${i}.title`, 'Enter your job title');
    if (!r.from) add(`experience.${i}.from`, 'Enter when you started');
    else if (r.from.slice(0, 7) > ctx.today.slice(0, 7)) add(`experience.${i}.from`, 'The start date is in the future');
    if (r.from && r.to && r.to < r.from) add(`experience.${i}.to`, 'The end date is before the start date');
  });
  (a.family ?? []).forEach((r, i) => {
    if (!filled(r)) return;
    if (!r.name.trim()) add(`family.${i}.name`, 'Enter the name');
    else if (NAME_DIGIT.test(r.name)) add(`family.${i}.name`, 'A name does not contain numbers');
    if (!r.relationship.trim()) add(`family.${i}.relationship`, 'Enter the relationship');
    if (r.dob && r.dob > ctx.today) add(`family.${i}.dob`, 'The date of birth cannot be in the future');
  });

  if (a.declared !== true) add('declared', 'Please confirm the details are correct');
  return out;
}

/** On submit: the mobiles as the wizard keeps them (local digits); a UAE second contact keeps its international
    number. Call only once `joinerProblems` found nothing. */
export function withLocalPhones(a: JoiningAnswers, ctx: Pick<JoinerContext, 'template' | 'phoneDigits' | 'phoneCode'>) {
  const local = (v: string | undefined) => (v?.trim() ? localDigits(v, ctx) || v.trim() : v);
  return {
    ...a,
    personal: { ...a.personal, personalMobile: local(a.personal?.personalMobile) },
    bank: { ...a.bank, uanMobile: local(a.bank?.uanMobile) },
    emergency: (a.emergency ?? [])
      .filter((r, i) => i === 0 || filled(r, ['group']))
      .map((r, i) => ({ ...r, mobile: i === 0 || ctx.template === 'INDIA' ? local(r.mobile)! : r.mobile.trim() })),
  };
}

/* ------------------------------------------------------------------------------------------------ documents */

/** BR-ONB-025: the case's slots the joiner may fill — their own papers, where the frontend joining form asks for them
    (passport and Aadhaar both sides, PAN, the certificate, the photos and the location's other personal papers). Never
    the pay documents (offer letter, contract, incentive — they need Salary) or what HR prepares or collects (NDA, KPI,
    labour card, self approval, UAE driving licence). */
const JOINER_SLOT_KEYS: Record<Template, readonly string[]> = {
  UAE: [
    'passport-front',
    'passport-back',
    'emirates-id',
    'residence-visa',
    'education-certificate',
    'passport-photo',
    'casual-photo-1',
    'casual-photo-2',
    'medical-insurance',
  ],
  INDIA: [
    'passport-front',
    'passport-back',
    'aadhaar-front',
    'aadhaar-back',
    'pan-card',
    'bank-statement',
    'education-certificate',
    'passport-photo',
    'casual-photo-1',
    'casual-photo-2',
    'insurance',
  ],
};

/** The joiner's slots, in the case list's order. */
export const joinerSlots = (template: Template): readonly DocumentSlot[] =>
  slotsFor(template).filter((s) => JOINER_SLOT_KEYS[template].includes(s.slot));

export const joinerSlot = (template: Template, key: string): DocumentSlot | undefined =>
  joinerSlots(template).find((s) => s.slot === key);

/** The one paper the form needs before it is sent (the frontend form's rule); the case's own list stays a warning (D10). */
export const JOINER_REQUIRED_SLOT = 'passport-photo';

/** Files taken on the public link: PDF, PNG or JPG, as a candidate's pre-offer documents — no Word files. */
export const JOINER_FILE_TYPES = ['.pdf', '.png', '.jpg', '.jpeg'] as const;

/** A file the joiner gave on the link (an onboarding document with no uploader account): theirs to replace or remove
    until they submit. Anything else in a slot — HR's upload, a pre-offer file — is "received" and never changes from
    the link. */
export const isJoinerFile = (f: { purpose: string; uploadedById: string | null }): boolean =>
  f.purpose === 'ONBOARDING_DOCUMENT' && f.uploadedById === null;

/** BR-ONB-025: a slot the HR team filled (their upload or a pre-offer file) never changes from the link. */
export const documentReceived = () =>
  conflict(
    'joining_form.document_received',
    'The HR team already has this document. Contact them if it needs to change.',
  );

/** BR-ONB-022 (papers): at submit the passport size photo is there, and both pages of the passport — in India also both
    sides of the Aadhaar card — or neither, whoever filled the slots. `present`: the case's filled slots. */
export function joinerDocumentProblems(present: ReadonlySet<string>, template: Template): JoinerProblem[] {
  const out: JoinerProblem[] = [];
  const pair = (a: string, b: string) => present.has(a) === present.has(b);
  if (!pair('passport-front', 'passport-back')) {
    out.push({
      field: 'documents.passport',
      message:
        template === 'INDIA'
          ? 'Attach both the front and the back page of the passport'
          : 'Attach both the photo page and the last page of the passport',
    });
  }
  if (template === 'INDIA' && !pair('aadhaar-front', 'aadhaar-back')) {
    out.push({ field: 'documents.aadhaar', message: 'Attach both sides of the Aadhaar card' });
  }
  if (!present.has(JOINER_REQUIRED_SLOT)) {
    out.push({ field: `documents.${JOINER_REQUIRED_SLOT}`, message: 'Attach a passport size photo' });
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------ import */

const nonEmpty = <T extends Record<string, Text>>(o: T | undefined): Partial<T> =>
  Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => typeof v === 'string' && v.trim() !== '')) as Partial<T>;

/** The sections an import would change (for the history and audit — names only, never values). */
export function importedSections(a: JoiningAnswers): string[] {
  const out: string[] = [];
  if (Object.keys(nonEmpty(a.personal)).length) out.push('personal');
  if (Object.keys(nonEmpty(a.identity)).length) out.push('identity');
  if (Object.keys(nonEmpty(a.bank)).length) out.push('bank');
  if ((a.emergency ?? []).some((r) => filled(r, ['group']))) out.push('emergency');
  if ((a.education ?? []).some((r) => filled(r))) out.push('education');
  if ((a.experience ?? []).some((r) => filled(r, ['mode']))) out.push('experience');
  if ((a.family ?? []).some((r) => filled(r))) out.push('family');
  return out;
}

/** HR fills the case from the joiner's answers (sealed values copied as they are — same key). Every value the joiner
    gave replaces the case's; what they left empty keeps the case's value. Rows replace the case's rows when the joiner
    gave any. Employment, salary, documents and settings never change. */
export function importIntoDraft(draft: Draft, a: JoiningAnswers): Draft {
  const out: Draft = structuredClone(draft);
  const personal = nonEmpty(a.personal);
  if (Object.keys(personal).length) out.personal = { ...out.personal, ...personal };
  const identity = nonEmpty(a.identity);
  if (Object.keys(identity).length) out.identity = { ...out.identity, ...identity };
  const bank = nonEmpty(a.bank);
  if (Object.keys(bank).length) out.bank = { ...out.bank, ...bank };
  const contacts = (a.emergency ?? []).filter((r) => filled(r, ['group']));
  if (contacts.length) out.emergency = contacts.map((r) => ({ ...r }));
  const education = (a.education ?? []).filter((r) => filled(r));
  if (education.length) out.education = education.map((r) => ({ ...r }));
  const experience = (a.experience ?? []).filter((r) => filled(r, ['mode']));
  if (experience.length) {
    out.experience = {
      totalExperience: out.experience?.totalExperience ?? '',
      rows: experience.map((r) => ({ ...r })),
    };
  }
  const family = (a.family ?? []).filter((r) => filled(r));
  if (family.length) out.family = family.map((r) => ({ ...r }));
  return out;
}
