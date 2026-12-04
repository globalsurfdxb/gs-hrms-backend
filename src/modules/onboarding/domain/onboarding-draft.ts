/* The onboarding case's draft (O1a; spec onboarding-offboarding.md §3, D1/D13): the wizard's answers by step, stored
   as JSON on the case. Saves are lenient — the wizard autosaves half-typed values — so only types and lengths are
   checked here (in the DTO); every field rule is checked at submit (O1b, BR-ONB-008/010).

   Secrets (passport, Emirates ID, Aadhaar, PAN, UAN, account number, the documents' free-text details) are stored only
   as FieldCipher output and returned masked (security rule 10). A save replaces each section it sends; inside it a
   secret that is **left out** keeps its stored value (the client only ever saw it masked), `""` clears it, and a new
   value replaces it. Pure: encryption is passed in. */

import { conflict } from '../../../shared/errors/app-error.js';

export type Template = 'UAE' | 'INDIA';
type Text = string | undefined;

export interface PersonalSection {
  fullName?: Text;
  firstName?: Text;
  middleName?: Text;
  lastName?: Text;
  personalMobile?: Text;
  personalEmail?: Text;
  dob?: Text;
  nationality?: Text;
  nationalityOther?: Text;
  gender?: Text;
  maritalStatus?: Text;
  bloodGroup?: Text;
  currentAddress?: Text;
  permanentAddress?: Text;
}

export interface EmploymentSection {
  companyId?: Text;
  departmentId?: Text;
  designationId?: Text;
  managerId?: Text;
  employmentType?: Text;
  /** The system role requested for the joiner (applied on approval, D6). */
  roleId?: Text;
  workEmail?: Text;
  joiningDate?: Text;
  seating?: Text;
  workPhone?: Text;
  extension?: Text;
}

export type IdentitySection = {
  passportName?: Text;
  passportNumber?: Text;
  passportExpiry?: Text;
  emiratesId?: Text;
  emiratesIdExpiry?: Text;
  visaExpiry?: Text;
  labourCardIssue?: Text;
  labourCardExpiry?: Text;
  aadhaarName?: Text;
  aadhaar?: Text;
  panName?: Text;
  pan?: Text;
};

export type BankSection = {
  paymentMode?: Text;
  bankName?: Text;
  accountName?: Text;
  accountNumber?: Text;
  branchCode?: Text;
  branchName?: Text;
  pfEnrolled?: Text;
  uan?: Text;
  uanMobile?: Text;
  pfMemberId?: Text;
  epsEligibility?: Text;
};

export interface MoneyLine {
  label: string;
  amount: string;
}

export interface SalarySection {
  earnings: MoneyLine[];
  /** Typed deductions only (Advance Amount, Other Deductions); statutory ones are computed (BR-ONB-007). */
  deductions: MoneyLine[];
  pfFullWage: boolean;
  /** Offer lines the prefill could not map (shown to HR; frontend "not mapped"). */
  unmapped?: MoneyLine[];
}

export interface DocumentsSection {
  /** Document → expiry date. */
  expiries: Record<string, string>;
  /** Document → free-text details (secret: may hold passport / Aadhaar numbers). */
  details: Record<string, string>;
  notifyEmployee: boolean;
  reminderDays: number[];
  reminderTo: string[];
}

export interface Draft {
  personal?: PersonalSection;
  employment?: EmploymentSection;
  identity?: IdentitySection;
  emergency?: { group: string; name: string; relationship: string; mobile: string }[];
  experience?: {
    totalExperience: string;
    rows: { company: string; title: string; location: string; from: string; to: string; mode: string }[];
  };
  education?: {
    qualification: string;
    institution: string;
    course: string;
    field: string;
    startYear: string;
    endYear: string;
  }[];
  family?: { name: string; relationship: string; occupation: string; dob: string }[];
  bank?: BankSection;
  salary?: SalarySection;
  documents?: DocumentsSection;
  assets?: { flags: string[] };
}

export const SECTIONS = [
  'personal',
  'employment',
  'identity',
  'emergency',
  'experience',
  'education',
  'family',
  'bank',
  'salary',
  'documents',
  'assets',
] as const;
export type Section = (typeof SECTIONS)[number];

export const IDENTITY_SECRETS = ['passportNumber', 'emiratesId', 'aadhaar', 'pan'] as const;
export const BANK_SECRETS = ['accountNumber', 'uan'] as const;

/** Which permission a section needs on top of Onboarding (spec §6). */
export const SENSITIVE: Partial<Record<Section, 'identityBank' | 'salary'>> = {
  identity: 'identityBank',
  bank: 'identityBank',
  salary: 'salary',
};

export const STEPS = 10;
export const EDITABLE = ['DRAFT', 'SENT_BACK'] as const;
export type CaseStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'SENT_BACK' | 'APPROVED' | 'DISCARDED';

/** Saving needs a case still being filled in (or sent back, O1b). */
export function assertEditable(status: CaseStatus): void {
  if (!(EDITABLE as readonly string[]).includes(status)) {
    throw conflict('onboarding.not_editable', 'This onboarding can no longer be changed');
  }
}

/** Only a DRAFT is discarded; after submit the employee is closed through Offboarding (D14, BR-ONB-009). */
export function assertDiscardable(status: CaseStatus): void {
  if (status !== 'DRAFT') {
    throw conflict('onboarding.not_draft', 'Only an onboarding not yet submitted can be discarded; use Offboarding');
  }
}

/** Normalised secret as stored before encryption (spaces out; upper case for letter numbers). */
export function normaliseSecret(field: string, value: string): string {
  const v = value.trim();
  if (['aadhaar', 'uan', 'accountNumber'].includes(field)) return v.replace(/\s+/g, '').toUpperCase();
  if (['pan', 'passportNumber'].includes(field)) return v.replace(/\s+/g, '').toUpperCase();
  return v;
}

type Seal = (plain: string) => string;

/** A section with secrets: the incoming one replaces the stored one, but a secret left out keeps its stored cipher,
    "" clears it, and a value is normalised and sealed. */
export function mergeSecrets<T extends Record<string, Text>>(
  stored: T | undefined,
  incoming: T,
  secrets: readonly string[],
  seal: Seal,
): T {
  const out: Record<string, Text> = {};
  for (const [k, v] of Object.entries(incoming)) if (!secrets.includes(k) && v !== undefined) out[k] = v;
  for (const k of secrets) {
    const v = incoming[k];
    if (v === undefined) {
      if (stored?.[k]) out[k] = stored[k];
    } else if (v.trim() !== '') {
      out[k] = seal(normaliseSecret(k, v));
    }
  }
  return out as T;
}

/** The documents' details: each value is a secret; a document left out keeps its stored text, "" clears it. */
export function mergeDetails(
  stored: Record<string, string> | undefined,
  incoming: Record<string, string>,
  seal: Seal,
): Record<string, string> {
  // A Map, then Object.fromEntries: document names come from the client, so they are never used to write onto an
  // object (no prototype pollution through "__proto__").
  const out = new Map(Object.entries(stored ?? {}));
  for (const [doc, text] of Object.entries(incoming)) {
    if (text.trim() === '') out.delete(doc);
    else out.set(doc, seal(text.trim()));
  }
  return Object.fromEntries(out);
}

/** Document names that must never become object keys. */
export const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** The joiner's display name from the personal step (India builds it from the parts). */
export function nameOf(p: PersonalSection | undefined, template: Template): string | null {
  if (!p) return null;
  const parts = [p.firstName, p.middleName, p.lastName].map((x) => x?.trim()).filter(Boolean);
  const built = template === 'INDIA' && parts.length ? parts.join(' ') : null;
  const name = (built ?? p.fullName ?? '').trim().replace(/\s+/g, ' ');
  return name || null;
}

/** Changing the work location keeps what does not depend on it and clears the rest (frontend P:1195-1211). */
export function afterLocationChange(d: Draft): Draft {
  const p = d.personal ?? {};
  const kept: Draft = {
    personal: {
      fullName: p.fullName,
      maritalStatus: p.maritalStatus,
      gender: p.gender,
      bloodGroup: p.bloodGroup,
      nationality: p.nationality,
      nationalityOther: p.nationalityOther,
      personalEmail: p.personalEmail,
      currentAddress: p.currentAddress,
      permanentAddress: p.permanentAddress,
    },
    employment: {
      employmentType: d.employment?.employmentType,
      roleId: d.employment?.roleId,
      workEmail: d.employment?.workEmail,
      joiningDate: d.employment?.joiningDate,
      extension: d.employment?.extension,
    },
    identity: d.identity?.passportNumber ? { passportNumber: d.identity.passportNumber } : undefined,
    emergency: d.emergency?.map((e) => ({ ...e, mobile: '' })),
    experience: d.experience,
    education: d.education,
    family: d.family,
    bank: d.bank?.bankName ? { bankName: d.bank.bankName } : undefined,
    assets: d.assets,
  };
  return JSON.parse(JSON.stringify(kept)) as Draft;
}

/** Progress shown in lists: the furthest step reached, as a percent. */
export const progressOf = (step: number) => Math.round((Math.min(Math.max(step, 1), STEPS) / STEPS) * 100);
