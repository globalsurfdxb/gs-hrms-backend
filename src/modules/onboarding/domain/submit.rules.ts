/* Submit, approval, send back and resubmit (O1b; spec onboarding-offboarding.md §4–5, decisions D2/D4/D6/D7/D14).
   Pure — no Nest, no Prisma. The employees module checks every format and reference of the record it receives
   (`checkNewEmployee`); this adds what the wizard requires before an employee is created (D7) and the case rules. */

import { conflict, forbidden } from '../../../shared/errors/app-error.js';
import type { CaseStatus, Draft, Template } from './onboarding-draft.js';

/** One problem, placed on the wizard step that fixes it. */
export interface SubmitProblem {
  /** Wizard step 1–10. */
  step: number;
  /** Path in the draft, e.g. `personal.dob`, `identity.pan`, `emergency.0.mobile`. */
  field: string;
  message: string;
}

/** The wizard's steps, by draft section (frontend order). */
export const STEP_OF: Record<string, number> = {
  personal: 1,
  employment: 2,
  identity: 3,
  emergency: 4,
  experience: 5,
  education: 5,
  family: 6,
  bank: 7,
  salary: 8,
  documents: 9,
  assets: 10,
};

export const PROBATION_MONTHS = 6;
export const MIN_AGE = 18;
/** Names: letters, spaces and . ' - only (D7: no digits). */
const NAME = /^[\p{L}][\p{L} .'-]*$/u;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** BR-ONB-012: joining date + 6 months, clamped to the month's last day (31 Aug → 28/29 Feb). */
export function probationEnd(joining: string, months = PROBATION_MONTHS): string {
  const [y, m, d] = joining.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

/** Whole years between a date of birth and a day (both YYYY-MM-DD). */
export function ageOn(dob: string, day: string): number {
  const [by, bm, bd] = dob.split('-').map(Number);
  const [y, m, d] = day.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

export interface RequiredContext {
  template: Template;
  /** Local digits of the location's phone numbers (UAE 9, India 10). */
  phoneDigits: number;
  /** YYYY-MM-DD in the location's timezone. */
  today: string;
}

/** D7: what the wizard requires before submit (formats of what is given are the employees module's check). */
export function requiredProblems(d: Draft, ctx: RequiredContext): SubmitProblem[] {
  const out: SubmitProblem[] = [];
  const add = (field: string, message: string) => out.push({ step: STEP_OF[field.split('.')[0]!]!, field, message });
  const has = (v: string | undefined) => !!v?.trim();
  const p = d.personal ?? {};
  const e = d.employment ?? {};
  const id = d.identity ?? {};
  const b = d.bank ?? {};

  // 1 Personal
  const names = ctx.template === 'INDIA' ? (['firstName', 'middleName', 'lastName'] as const) : (['fullName'] as const);
  if (ctx.template === 'INDIA') {
    if (!has(p.firstName)) add('personal.firstName', 'First name is required');
    if (!has(p.lastName)) add('personal.lastName', 'Last name is required');
  } else if (!has(p.fullName)) add('personal.fullName', 'Full name (as per passport) is required');
  for (const n of names) {
    const v = p[n]?.trim();
    if (v && !NAME.test(v)) add(`personal.${n}`, 'Names use letters, spaces, apostrophes, dots and hyphens only');
  }
  if (!has(p.personalMobile)) add('personal.personalMobile', 'Personal mobile is required');
  else if (!new RegExp(`^\\d{${ctx.phoneDigits}}$`).test(p.personalMobile!.replace(/\s/g, ''))) {
    add('personal.personalMobile', `Personal mobile is ${ctx.phoneDigits} digits (without the country code)`);
  }
  if (!has(p.personalEmail)) add('personal.personalEmail', 'Personal email is required');
  else if (!EMAIL.test(p.personalEmail!.trim())) add('personal.personalEmail', 'Personal email is not valid');
  if (!has(p.dob)) add('personal.dob', 'Date of birth is required');
  else if (!DAY.test(p.dob!) || p.dob! >= ctx.today) add('personal.dob', 'Date of birth must be in the past');
  else if (ageOn(p.dob!, ctx.today) < MIN_AGE) add('personal.dob', `The joiner must be at least ${MIN_AGE}`);
  if (!has(p.nationality)) add('personal.nationality', 'Nationality is required');
  else if (p.nationality === 'Other' && !has(p.nationalityOther)) {
    add('personal.nationalityOther', 'Type the nationality');
  }
  if (!has(p.gender)) add('personal.gender', 'Gender is required');
  if (!has(p.maritalStatus)) add('personal.maritalStatus', 'Marital status is required');
  if (!has(p.currentAddress)) add('personal.currentAddress', 'Current address is required');

  // 2 Employment
  if (!has(e.companyId)) add('employment.companyId', 'Organization is required');
  if (!has(e.departmentId)) add('employment.departmentId', 'Department is required');
  if (!has(e.designationId)) add('employment.designationId', 'Designation is required');
  if (!has(e.employmentType)) add('employment.employmentType', 'Employment type is required');
  else if (!EMPLOYMENT_TYPE[e.employmentType!]) {
    add('employment.employmentType', 'Employment type must be Permanent, Contract or Probation');
  }
  if (!has(e.workEmail)) add('employment.workEmail', 'Work email is required');
  if (!has(e.joiningDate)) add('employment.joiningDate', 'Joining date is required');

  // 3 Identity
  if (ctx.template === 'UAE') {
    if (!has(id.passportNumber)) add('identity.passportNumber', 'Passport number is required');
  } else {
    if (!has(id.aadhaar)) add('identity.aadhaar', 'Aadhaar number is required');
    if (!has(id.aadhaarName)) add('identity.aadhaarName', 'Name as per Aadhaar is required');
    if (!has(id.pan)) add('identity.pan', 'PAN is required');
    if (!has(id.panName)) add('identity.panName', 'Name as per PAN is required');
  }
  if (has(id.passportNumber) && !has(id.passportExpiry)) {
    add('identity.passportExpiry', 'Passport expiry is required with a passport number');
  }

  // 4 Emergency
  if (!(d.emergency ?? []).some((c) => has(c.name) || has(c.mobile))) {
    add('emergency', 'At least one emergency contact is required');
  }

  // 7 Bank & PF
  if (!has(b.paymentMode)) add('bank.paymentMode', 'Payment mode is required');
  if (!has(b.bankName)) add('bank.bankName', 'Bank name is required');
  if (!has(b.accountName)) add('bank.accountName', 'Account holder name is required');
  if (!has(b.accountNumber)) add('bank.accountNumber', 'Account number / IBAN is required');
  if (ctx.template === 'INDIA') {
    if (!has(b.branchCode)) add('bank.branchCode', 'IFSC is required');
    if (!has(b.branchName)) add('bank.branchName', 'Branch name is required');
    if (!has(b.pfEnrolled)) add('bank.pfEnrolled', 'Say whether the joiner is already enrolled in PF');
    else if (b.pfEnrolled === 'Yes') {
      // BR-ONB-008: an enrolled joiner brings their UAN and the mobile linked to it.
      if (!has(b.uan)) add('bank.uan', 'UAN is required when the joiner is enrolled in PF');
      if (!has(b.uanMobile)) add('bank.uanMobile', 'The mobile linked to the UAN is required');
    }
  }

  // 8 Salary: the basic line, more than zero.
  const basicLabel = ctx.template === 'INDIA' ? 'Basic' : 'Basic Salary';
  const basic = d.salary?.earnings.find((l) => l.label.trim() === basicLabel);
  if (!basic || !(Number(basic.amount) > 0)) add('salary.earnings', `${basicLabel} must be more than zero`);
  return out;
}

/** Frontend employment types → the employee record (EmploymentType). */
export const EMPLOYMENT_TYPE: Record<string, 'PERMANENT' | 'CONTRACT' | 'PROBATION'> = {
  Permanent: 'PERMANENT',
  Contract: 'CONTRACT',
  Probation: 'PROBATION',
};

/** Where an employees-module problem is fixed in the wizard: its field path in the employee record → draft path. */
export function draftFieldOf(employeeField: string): string {
  const [head, ...rest] = employeeField.split('.');
  const tail = rest.join('.');
  const direct: Record<string, string> = {
    fullName: 'personal.fullName',
    email: 'employment.workEmail',
    employmentType: 'employment.employmentType',
    dateOfJoining: 'employment.joiningDate',
    locationId: 'employment.locationId',
    companyId: 'employment.companyId',
    departmentId: 'employment.departmentId',
    designationId: 'employment.designationId',
    reportingManagerId: 'employment.managerId',
  };
  if (direct[employeeField]) return direct[employeeField];
  const profile: Record<string, string> = {
    dateOfBirth: 'personal.dob',
    workPhone: 'employment.workPhone',
    extension: 'employment.extension',
    seatingLocation: 'employment.seating',
    probationEnd: 'employment.joiningDate',
  };
  switch (head) {
    case 'profile':
      return profile[tail] ?? `personal.${tail}`;
    case 'dateOfBirth':
      return 'personal.dob';
    case 'emergencyContacts':
      return `emergency.${tail}`;
    case 'experience': {
      const [i, f] = rest;
      const field = f === 'fromDate' ? 'from' : f === 'toDate' ? 'to' : f === 'workMode' ? 'mode' : f;
      return `experience.rows.${i}${field ? `.${field}` : ''}`;
    }
    case 'education':
      return `education.${tail}`;
    case 'family':
      return `family.${tail.replace('dateOfBirth', 'dob')}`;
    case 'identityBank':
      return `${BANK_FIELDS.has(tail) ? 'bank' : 'identity'}.${tail}`;
    case 'salary':
      return tail ? `salary.${tail}` : 'salary';
    default:
      return employeeField;
  }
}

const BANK_FIELDS = new Set([
  'paymentMode',
  'bankName',
  'accountName',
  'accountNumber',
  'branchCode',
  'branchName',
  'pfEnrolled',
  'uan',
  'uanMobile',
  'pfMemberId',
  'epsEligibility',
]);

/** A problem from the employees module, placed on its wizard step. */
export const placed = (p: { field: string; message: string }): SubmitProblem => {
  const field = draftFieldOf(p.field);
  return { step: STEP_OF[field.split('.')[0]!] ?? 2, field, message: p.message };
};

/* ------------------------------------------------------------------ case rules (spec §4) */

export function assertSubmittable(status: CaseStatus): void {
  if (status !== 'DRAFT')
    throw conflict('onboarding.not_draft', 'Only an onboarding not yet submitted can be submitted');
}

export function assertResubmittable(status: CaseStatus): void {
  if (status !== 'SENT_BACK') throw conflict('onboarding.not_sent_back', 'Only a sent-back onboarding is resubmitted');
}

/** BR-ONB-005: only PENDING_APPROVAL is approved or sent back. */
export function assertDecidable(status: CaseStatus): void {
  if (status !== 'PENDING_APPROVAL') {
    throw conflict('onboarding.not_pending', 'Only an onboarding awaiting approval can be approved or sent back');
  }
}

/** BR-ONB-014: the approver is not the person who submitted or last resubmitted it. */
export function assertNotOwnSubmission(submittedById: string | null, deciderId: string): void {
  if (submittedById === deciderId) {
    throw forbidden('onboarding.own_submission', 'Someone other than the person who submitted it must decide');
  }
}

/** Events that put data into the case: a save, adding or removing a document (O3), and filling the case from the
    joiner's submitted form (O2, BR-ONB-023 — whoever imports puts that data in). */
export const EDITING_ACTIONS: ReadonlySet<string> = new Set([
  'saved',
  'document_added',
  'document_removed',
  'joining_form_imported',
]);

/** The people who put data into the case: everyone with a save or a document change on it. */
export const editorsOf = (events: readonly { action: string; actorId: string | null }[]): Set<string> =>
  new Set(events.filter((e) => EDITING_ACTIONS.has(e.action) && e.actorId).map((e) => e.actorId!));

/** BR-ONB-014: nobody approves data they entered themselves — anyone who ever saved the case (security check of
    O1b, M1). They may still send it back. */
export function assertNotEditor(editors: ReadonlySet<string>, approverId: string): void {
  if (editors.has(approverId)) {
    throw forbidden('onboarding.own_changes', 'Someone who did not fill in this onboarding must approve it');
  }
}

/** The system roles that hand out the most access: only a Super Admin approves a joiner for them (D6, BR-ONB-013). */
export const PRIVILEGED_ROLES = ['Super Admin', 'HR'] as const;

/** BR-ONB-013: a privileged system role needs a Super Admin approver. Custom roles are covered by BR-IAM-006. */
export function assertMayGrantRole(requested: { name: string; system: boolean }, approver: { roleName: string }): void {
  if (requested.system && (PRIVILEGED_ROLES as readonly string[]).includes(requested.name)) {
    if (approver.roleName !== 'Super Admin') {
      throw forbidden(
        'onboarding.privileged_role',
        `Only a Super Admin can approve a joiner who will be ${requested.name}`,
      );
    }
  }
}

/** D13 / data minimisation: after approval the employee record holds the answers — the case keeps only its settings. */
export function keptAfterApproval(d: Draft): Draft {
  return {
    salary: d.salary ? { earnings: [], deductions: [], pfFullWage: d.salary.pfFullWage } : undefined,
    documents: d.documents ? { ...d.documents, details: {} } : undefined,
    assets: d.assets,
  };
}
