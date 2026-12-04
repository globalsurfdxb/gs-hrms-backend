import { AppError } from '../../../shared/errors/app-error.js';

/* Pure business rules for candidates — no Nest, no Prisma. Unit-tested in candidate.rules.spec.ts.
   Rule ids refer to docs/modules/hiring.md. Source of behaviour: gs-hrms lib/hiringStore.ts (addCandidate,
   findDuplicates, updateCandidateTags, addCandidateNote) and components/hiring/HiringForms.tsx (CandidateForm). */

export const CANDIDATE_SOURCES = [
  'LINKEDIN',
  'NAUKRI',
  'BAYT',
  'INDEED',
  'EMPLOYEE_REFERRAL',
  'AGENCY',
  'CAREERS_PAGE',
  'DIRECT',
] as const;
export type CandidateSource = (typeof CANDIDATE_SOURCES)[number];

export const MAX_TAGS = 20;

const digits = (s: string) => s.replace(/\D/g, '');

/** The last nine digits identify a phone number whatever country code or spacing was typed (frontend `phoneKey`). */
export const phoneKey = (phone: string) => digits(phone).slice(-9);

/** What a duplicate is matched on: the lower-case email, and the phone key once it has 7 or more digits. */
export function duplicateKeys(email: string, phone: string): { email: string | null; phoneKey: string | null } {
  const e = email.trim().toLowerCase();
  const p = phoneKey(phone);
  return { email: e || null, phoneKey: p.length >= 7 ? p : null };
}

/** Trimmed, de-duplicated (case-insensitive, first spelling kept), at most MAX_TAGS. */
export function normaliseTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out = tags.map((t) => t.trim()).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
  if (out.length > MAX_TAGS) throw new AppError('candidate.too_many_tags', `Use at most ${MAX_TAGS} tags`);
  return out;
}

export interface CandidateInputCheck {
  name: string;
  email: string;
  phone: string;
  source: CandidateSource;
  referrerId: string | null;
  agency: string | null;
  consent: boolean;
  tags: readonly string[];
}

export interface CheckedCandidate {
  name: string;
  email: string;
  phone: string;
  phoneKey: string;
  referrerId: string | null;
  agency: string | null;
  tags: string[];
}

/** BR-HIR-007: name, phone with ≥7 digits, consent; a referral names the referrer, an agency source the agency.
    Referrer and agency are dropped for other sources. Returns the normalised values. */
export function checkCandidateInput(i: CandidateInputCheck): CheckedCandidate {
  const name = i.name.replace(/\s+/g, ' ').trim();
  if (!name) throw new AppError('candidate.name_required', 'Name is required');
  const phone = i.phone.trim();
  if (digits(phone).length < 7) throw new AppError('candidate.invalid_phone', 'Enter a valid phone number');
  if (!i.consent) {
    throw new AppError('candidate.consent_required', 'Confirm the candidate has consented to their data being stored');
  }
  const referrerId = i.source === 'EMPLOYEE_REFERRAL' ? i.referrerId : null;
  if (i.source === 'EMPLOYEE_REFERRAL' && !referrerId) {
    throw new AppError('candidate.referrer_required', 'Choose the referring employee');
  }
  const agency = i.source === 'AGENCY' ? (i.agency?.trim() ?? '') : '';
  if (i.source === 'AGENCY' && !agency) throw new AppError('candidate.agency_required', 'Enter the agency name');
  return {
    name,
    email: i.email.trim().toLowerCase(),
    phone,
    phoneKey: phoneKey(phone),
    referrerId,
    agency: agency || null,
    tags: normaliseTags(i.tags),
  };
}

/** What can be corrected on a candidate (BR-HIR-047). Amounts are decimal strings ("9000.00"). */
export interface CandidateEditable {
  name: string;
  email: string;
  phone: string;
  currentCity: string;
  currentCompany: string;
  currentTitle: string;
  experienceYears: number;
  noticeDays: number;
  currentSalary: string | null;
  expectedSalary: string | null;
  visaStatus: string;
  source: CandidateSource;
  referrerId: string | null;
  agency: string | null;
  cvName: string | null;
  links: string;
}

export type CandidateEdit = { [K in keyof CandidateEditable]?: CandidateEditable[K] | null };

const money = (v: string | null) => (v === null ? null : Number(v).toFixed(2));
const text = (v: string | null | undefined, keep: string) => (v === undefined ? keep : (v?.trim() ?? ''));

/** BR-HIR-047 (Q17): the edit laid over the current values — a field left out keeps its value, null clears an
    optional one — checked with the same rules as adding (BR-HIR-007). Returns the result and the fields that changed. */
export function applyCandidateEdit(
  before: CandidateEditable,
  e: CandidateEdit,
): { after: CandidateEditable; changed: (keyof CandidateEditable)[]; phoneKey: string } {
  const source = e.source ?? before.source;
  const checked = checkCandidateInput({
    name: e.name ?? before.name,
    email: e.email ?? before.email,
    phone: e.phone ?? before.phone,
    source,
    // A source switched to referral or agency needs the referrer / agency sent with it (or already stored).
    referrerId: e.referrerId === undefined ? before.referrerId : e.referrerId,
    agency: e.agency === undefined ? before.agency : e.agency,
    consent: true,
    tags: [],
  });
  const after: CandidateEditable = {
    name: checked.name,
    email: checked.email,
    phone: checked.phone,
    currentCity: text(e.currentCity, before.currentCity),
    currentCompany: text(e.currentCompany, before.currentCompany),
    currentTitle: text(e.currentTitle, before.currentTitle),
    experienceYears: e.experienceYears ?? before.experienceYears,
    noticeDays: e.noticeDays ?? before.noticeDays,
    currentSalary: e.currentSalary === undefined ? money(before.currentSalary) : money(e.currentSalary),
    expectedSalary: e.expectedSalary === undefined ? money(before.expectedSalary) : money(e.expectedSalary),
    visaStatus: text(e.visaStatus, before.visaStatus),
    source,
    referrerId: checked.referrerId,
    agency: checked.agency,
    cvName: e.cvName === undefined ? before.cvName : e.cvName,
    links: text(e.links, before.links),
  };
  const was: CandidateEditable = {
    ...before,
    currentSalary: money(before.currentSalary),
    expectedSalary: money(before.expectedSalary),
  };
  const changed = (Object.keys(after) as (keyof CandidateEditable)[]).filter((k) => after[k] !== was[k]);
  return { after, changed, phoneKey: checked.phoneKey };
}
