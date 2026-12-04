/* A whole employee record arriving from Onboarding (O1b, spec onboarding-offboarding.md BR-ONB-010): every rule the
   employees module applies when its pages save the same fields — the DTO rules (lists, phone, email, lengths) and the
   domain rules (BR-EMP-001/002/003/008/009/010, salary). Pure — no Nest, no Prisma. Onboarding adds its own required
   fields (D7) on top; this checks what is given. */

import { checkPlacement, type PlacementFacts } from './employment.rules.js';
import {
  ALL_FIELDS,
  checkIdentityBank,
  normalise,
  SECRET_FIELDS,
  type IdentityBankField,
  type IdentityBankState,
  type SecretField,
} from './identity-bank.rules.js';
import {
  BLOOD_GROUPS,
  checkProfile,
  GENDERS,
  MARITAL_STATUSES,
  PHONE,
  WORK_MODES,
  type LocationTemplate,
  type ProfileProblem,
} from './profile.rules.js';
import { AMOUNT, checkSalary, cleanLabel, toMinor, type SalaryLine } from './salary.rules.js';

export const EMPLOYMENT_TYPES = ['PERMANENT', 'CONTRACT', 'PROBATION'] as const;
export type EmploymentTypeId = (typeof EMPLOYMENT_TYPES)[number];

/** Work and personal email: one @, a dot in the domain, no spaces. */
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Opt = string | null;

export interface NewEmployeeProfile {
  firstName: Opt;
  middleName: Opt;
  lastName: Opt;
  /** YYYY-MM-DD */
  dateOfBirth: Opt;
  nationality: Opt;
  gender: Opt;
  maritalStatus: Opt;
  bloodGroup: Opt;
  personalEmail: Opt;
  personalMobile: Opt;
  currentAddress: Opt;
  permanentAddress: Opt;
  workPhone: Opt;
  extension: Opt;
  seatingLocation: Opt;
  /** YYYY-MM-DD */
  probationEnd: Opt;
  totalExperience: Opt;
}

export interface MoneyLineInput {
  label: string;
  /** "9000" or "9000.50" */
  amount: string;
}

/** Everything a new employee is created with. Identity / bank values are plain here; the writer encrypts them. */
export interface NewEmployee {
  fullName: string;
  /** Work email (lower-cased by the writer). */
  email: string;
  locationId: string;
  companyId: string;
  departmentId: Opt;
  designationId: Opt;
  reportingManagerId: Opt;
  employmentType: EmploymentTypeId;
  /** YYYY-MM-DD */
  dateOfJoining: string;
  profile: NewEmployeeProfile;
  emergencyContacts: { group: string; name: string; relationship: string; mobile: string }[];
  experience: { company: string; location: string; fromDate: Opt; toDate: Opt; title: string; workMode: string }[];
  education: {
    qualification: string;
    institution: string;
    course: string;
    field: string;
    startYear: number | null;
    endYear: number | null;
  }[];
  family: { name: string; relationship: string; occupation: string; dateOfBirth: Opt }[];
  identityBank: IdentityBankState;
  salary: { earnings: MoneyLineInput[]; deductions: MoneyLineInput[] };
}

export interface NewEmployeeContext {
  template: LocationTemplate;
  /** YYYY-MM-DD in the location's timezone. */
  today: string;
  seating: readonly string[];
  facts: PlacementFacts;
  /** Another employee already has this work email. */
  emailTaken: boolean;
  /** The employee being replaced (resubmit), or undefined for a new one. */
  employeeId?: string;
}

/** Secrets normalised as the employees pages store them; blanks become null. */
export function normaliseIdentityBank(s: IdentityBankState): IdentityBankState {
  const out: IdentityBankState = {};
  for (const f of ALL_FIELDS) {
    const v = s[f]?.trim();
    if (!v) continue;
    out[f] = (SECRET_FIELDS as readonly string[]).includes(f) ? normalise(f as SecretField, v) : v;
  }
  return out;
}

/** Salary lines in fils / paise with cleaned labels; null when an amount is not money. */
export function salaryLines(lines: readonly MoneyLineInput[]): SalaryLine[] | null {
  if (lines.some((l) => !AMOUNT.test(l.amount))) return null;
  return lines.map((l) => ({ label: cleanLabel(l.label), minor: toMinor(l.amount) }));
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Every problem with the record, as `{ field, message }` (field paths like `profile.gender`, `identityBank.pan`). */
export function checkNewEmployee(e: NewEmployee, ctx: NewEmployeeContext): ProfileProblem[] {
  const out: ProfileProblem[] = [];
  const add = (field: string, message: string) => out.push({ field, message });
  const p = e.profile;

  if (!e.fullName.trim()) add('fullName', 'Full name is required');
  if (!EMAIL.test(e.email)) add('email', 'Work email is not a valid email address');
  else if (ctx.emailTaken) add('email', 'Another employee already has this work email');
  if (!(EMPLOYMENT_TYPES as readonly string[]).includes(e.employmentType)) {
    add('employmentType', 'Employment type must be Permanent, Contract or Probation');
  }
  if (!DAY.test(e.dateOfJoining)) add('dateOfJoining', 'Joining date is required');

  // Profile — the lists and formats the profile page's DTO enforces.
  const inList = (field: keyof NewEmployeeProfile, list: readonly string[], name: string) => {
    if (p[field] && !list.includes(p[field])) add(`profile.${field}`, `${name} must be one of: ${list.join(', ')}`);
  };
  inList('gender', GENDERS, 'Gender');
  inList('maritalStatus', MARITAL_STATUSES, 'Marital status');
  inList('bloodGroup', BLOOD_GROUPS, 'Blood group');
  if (p.personalEmail && !EMAIL.test(p.personalEmail)) add('profile.personalEmail', 'Personal email is not valid');
  if (p.personalMobile && !PHONE.test(p.personalMobile)) {
    add('profile.personalMobile', 'Personal mobile must be a phone number (7–15 digits)');
  }
  if (p.workPhone && !PHONE.test(p.workPhone)) add('profile.workPhone', 'Work phone must be a phone number');
  if (p.seatingLocation && !ctx.seating.includes(p.seatingLocation)) {
    add('profile.seatingLocation', 'Seating is not one of the work location’s seats');
  }
  for (const f of ['dateOfBirth', 'probationEnd'] as const) {
    if (p[f] && !DAY.test(p[f])) add(`profile.${f}`, 'Must be a date YYYY-MM-DD');
  }

  e.emergencyContacts.forEach((c, i) => {
    if (!c.name.trim()) add(`emergencyContacts.${i}.name`, 'Each emergency contact needs a name');
    if (!c.relationship.trim())
      add(`emergencyContacts.${i}.relationship`, 'Each emergency contact needs a relationship');
    if (!PHONE.test(c.mobile)) add(`emergencyContacts.${i}.mobile`, 'Mobile must be a phone number (7–15 digits)');
  });
  e.experience.forEach((x, i) => {
    if (!x.company.trim()) add(`experience.${i}.company`, 'Each experience row needs a company');
    if (x.workMode && !(WORK_MODES as readonly string[]).includes(x.workMode)) {
      add(`experience.${i}.workMode`, `Work mode must be one of: ${WORK_MODES.join(', ')}`);
    }
  });
  e.education.forEach((x, i) => {
    if (!x.qualification.trim()) add(`education.${i}.qualification`, 'Each education row needs a qualification');
    for (const f of ['startYear', 'endYear'] as const) {
      const y = x[f];
      if (y != null && (!Number.isInteger(y) || y < 1950 || y > 2100)) add(`education.${i}.${f}`, 'Year 1950–2100');
    }
  });
  e.family.forEach((f, i) => {
    if (!f.name.trim()) add(`family.${i}.name`, 'Each family member needs a name');
    if (!f.relationship.trim()) add(`family.${i}.relationship`, 'Each family member needs a relationship');
    if (f.dateOfBirth && f.dateOfBirth >= ctx.today)
      add(`family.${i}.dateOfBirth`, 'Date of birth must be in the past');
  });
  out.push(
    ...checkProfile(
      {
        dateOfBirth: p.dateOfBirth,
        emergencyContacts: e.emergencyContacts,
        experience: e.experience,
        education: e.education,
      },
      ctx.template,
      ctx.today,
    ),
  );

  // Identity, bank and PF: every value given is checked (a new record — nothing older to protect).
  const ib = normaliseIdentityBank(e.identityBank);
  const given = new Set(Object.keys(ib) as IdentityBankField[]);
  for (const pr of checkIdentityBank(ib, given, ctx.template)) add(`identityBank.${pr.field}`, pr.message);

  // Salary.
  const earnings = salaryLines(e.salary.earnings);
  const deductions = salaryLines(e.salary.deductions);
  if (!earnings || !deductions) add('salary', 'Amounts are numbers with up to 2 decimals');
  else for (const pr of checkSalary(earnings, deductions)) add(`salary.${pr.field}`, pr.message);

  // Placement (BR-EMP-002/003): everything is new, so everything is checked.
  for (const pr of checkPlacement(
    {
      employeeId: ctx.employeeId ?? '',
      locationId: e.locationId,
      companyId: e.companyId,
      departmentId: e.departmentId,
      designationId: e.designationId,
      reportingManagerId: e.reportingManagerId,
    },
    ctx.facts,
    { organisation: true, companyChanged: true, manager: true },
  )) {
    add(pr.field, pr.message);
  }
  return out;
}
