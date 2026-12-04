import type { NewEmployee } from '../../employees/employees.public.js';
import {
  BANK_SECRETS,
  IDENTITY_SECRETS,
  nameOf,
  type Draft,
  type MoneyLine,
  type Template,
} from '../domain/onboarding-draft.js';
import { statutoryPreview } from '../domain/statutory.js';
import { EMPLOYMENT_TYPE, probationEnd } from '../domain/submit.rules.js';

/* The draft → the employee record the employees module creates (O1b, BR-ONB-010). Secrets are opened here with the
   caller's `reveal` (FieldCipher) and passed in memory only; the employees module encrypts them again. Rows the
   person left completely blank are dropped; blanks become null. Statutory deductions are computed from the salary
   lines (BR-ONB-007) — never taken from the client. */

export interface MapContext {
  template: Template;
  locationId: string;
  phoneCode: string;
  reveal: (cipherText: string) => string;
}

const blank = (v: string | undefined | null) => !v?.trim();
const opt = (v: string | undefined | null) => (blank(v) ? null : v!.trim());
const allBlank = (row: object) => Object.values(row).every((v) => typeof v !== 'string' || blank(v));
const year = (v: string) => (blank(v) ? null : Number(v));

/** Earnings / deductions worth saving: a label and a positive amount. */
const nonZero = (lines: readonly MoneyLine[] | undefined) =>
  (lines ?? [])
    .filter((l) => !blank(l.label) && Number(l.amount) > 0)
    .map((l) => ({ label: l.label, amount: l.amount }));

export function toNewEmployee(d: Draft, ctx: MapContext): NewEmployee {
  const p = d.personal ?? {};
  const e = d.employment ?? {};
  const secrets = new Set<string>([...IDENTITY_SECRETS, ...BANK_SECRETS]);
  const identityBank: Record<string, string | null> = {};
  for (const [k, v] of Object.entries({ ...d.identity, ...d.bank })) {
    if (blank(v)) continue;
    identityBank[k] = secrets.has(k) ? ctx.reveal(v!) : v!.trim();
  }
  const earnings = nonZero(d.salary?.earnings);
  const typed = nonZero(d.salary?.deductions);
  const nationality = p.nationality === 'Other' ? p.nationalityOther : p.nationality;
  const statutory = statutoryPreview(ctx.template, earnings, typed, {
    pfOnFullWage: d.salary?.pfFullWage ?? false,
    uaeNational: nationality === 'UAE',
  }).deductions;
  const joining = e.joiningDate?.trim() ?? '';
  const mobile = p.personalMobile?.replace(/\s/g, '');

  return {
    fullName: nameOf(p, ctx.template) ?? '',
    email: e.workEmail?.trim().toLowerCase() ?? '',
    locationId: ctx.locationId,
    companyId: e.companyId?.trim() ?? '',
    departmentId: opt(e.departmentId),
    designationId: opt(e.designationId),
    reportingManagerId: opt(e.managerId),
    employmentType: EMPLOYMENT_TYPE[e.employmentType ?? ''] ?? ('' as never),
    dateOfJoining: joining,
    profile: {
      firstName: ctx.template === 'INDIA' ? opt(p.firstName) : null,
      middleName: ctx.template === 'INDIA' ? opt(p.middleName) : null,
      lastName: ctx.template === 'INDIA' ? opt(p.lastName) : null,
      dateOfBirth: opt(p.dob),
      nationality: opt(nationality),
      gender: opt(p.gender),
      maritalStatus: opt(p.maritalStatus),
      bloodGroup: opt(p.bloodGroup),
      personalEmail: opt(p.personalEmail)?.toLowerCase() ?? null,
      personalMobile: mobile ? `${ctx.phoneCode} ${mobile}` : null,
      currentAddress: opt(p.currentAddress),
      permanentAddress: opt(p.permanentAddress),
      workPhone: opt(e.workPhone),
      extension: opt(e.extension),
      seatingLocation: opt(e.seating),
      probationEnd: /^\d{4}-\d{2}-\d{2}$/.test(joining) ? probationEnd(joining) : null,
      totalExperience: opt(d.experience?.totalExperience),
    },
    emergencyContacts: (d.emergency ?? [])
      .filter((c) => !allBlank({ name: c.name, relationship: c.relationship, mobile: c.mobile }))
      .map((c) => ({
        group: c.group,
        name: c.name.trim(),
        relationship: c.relationship.trim(),
        mobile: c.mobile.trim(),
      })),
    experience: (d.experience?.rows ?? [])
      .filter((r) => !allBlank(r))
      .map((r) => ({
        company: r.company.trim(),
        location: r.location.trim(),
        fromDate: opt(r.from),
        toDate: opt(r.to),
        title: r.title.trim(),
        workMode: r.mode.trim(),
      })),
    education: (d.education ?? [])
      .filter((r) => !allBlank(r))
      .map((r) => ({
        qualification: r.qualification.trim(),
        institution: r.institution.trim(),
        course: r.course.trim(),
        field: r.field.trim(),
        startYear: year(r.startYear),
        endYear: year(r.endYear),
      })),
    family: (d.family ?? [])
      .filter((r) => !allBlank(r))
      .map((r) => ({
        name: r.name.trim(),
        relationship: r.relationship.trim(),
        occupation: r.occupation.trim(),
        dateOfBirth: opt(r.dob),
      })),
    identityBank,
    salary: { earnings, deductions: [...statutory, ...typed] },
  };
}
