/* Prefill from an accepted offer (BR-ONB-016; frontend `lib/hiringHandoff.ts`, extract §4.5): the joiner's name,
   email and phone, the job's company / department / designation and hiring manager, the joining date, experience,
   employment type and the salary lines. Pure. */

import type { Draft, MoneyLine, Template } from './onboarding-draft.js';

export interface PrefillOffer {
  currency: string;
  joiningDate: string;
  companyId: string;
  departmentId: string;
  designationId: string | null;
  hiringManagerId: string;
  employmentType: 'FULL_TIME' | 'CONTRACT' | 'INTERN';
  candidate: { name: string; email: string; phone: string; experienceYears: string };
  lines: MoneyLine[];
}

export const EMPLOYMENT_TYPE: Record<PrefillOffer['employmentType'], string> = {
  FULL_TIME: 'Permanent',
  CONTRACT: 'Contract',
  INTERN: 'Probation',
};

const SALARY_MAP: Record<Template, Record<string, string>> = {
  UAE: {
    Basic: 'Basic Salary',
    'Basic Salary': 'Basic Salary',
    Housing: 'Accommodation Allowance',
    'Housing Allowance': 'Accommodation Allowance',
    Transport: 'Transportation Allowance',
    'Transport Allowance': 'Transportation Allowance',
  },
  INDIA: {
    Basic: 'Basic',
    'House Rent Allowance': 'House Rent Allowance',
    HRA: 'House Rent Allowance',
    'Special Allowance': 'Fixed Allowance',
    'Other Allowance': 'Other Allowance',
  },
};

/** The local digits of a phone number: country code and a leading 0 dropped, the last `digits` kept. */
export function localDigits(phone: string, phoneCode: string, digits: number): string {
  let d = phone.replace(/\D/g, '');
  const code = phoneCode.replace(/\D/g, '');
  if (d.length > digits && code && d.startsWith(code)) d = d.slice(code.length);
  if (d.length > digits && d.startsWith('0')) d = d.slice(1);
  return d.length > digits ? d.slice(-digits) : d;
}

/** Offer lines → monthly salary lines of the location template. An INR offer is yearly (÷ 12, rounded, as the
    frontend); anything that does not map is listed in `unmapped`. */
export function salaryFromOffer(template: Template, currency: string, lines: readonly MoneyLine[]) {
  const yearly = currency === 'INR';
  const earnings: MoneyLine[] = [];
  const unmapped: MoneyLine[] = [];
  for (const l of lines) {
    const amount = Number(l.amount);
    if (!(amount > 0)) continue;
    const to = SALARY_MAP[template][l.label.trim()];
    if (!to) {
      unmapped.push({ label: l.label, amount: l.amount });
      continue;
    }
    const monthly = yearly ? Math.round(amount / 12) : amount;
    const existing = earnings.find((e) => e.label === to);
    if (existing) existing.amount = (Number(existing.amount) + monthly).toFixed(2);
    else earnings.push({ label: to, amount: monthly.toFixed(2) });
  }
  return { earnings, unmapped };
}

export function prefillDraft(
  o: PrefillOffer,
  location: { template: Template; phoneCode: string; phoneDigits: number },
): Draft {
  const name = o.candidate.name.trim().replace(/\s+/g, ' ');
  const parts = name.split(' ');
  const salary = salaryFromOffer(location.template, o.currency, o.lines);
  const years = Number(o.candidate.experienceYears);
  return {
    personal: {
      fullName: name,
      ...(location.template === 'INDIA'
        ? { firstName: parts[0], lastName: parts.length > 1 ? parts.slice(1).join(' ') : '' }
        : {}),
      personalEmail: o.candidate.email.toLowerCase(),
      personalMobile: localDigits(o.candidate.phone, location.phoneCode, location.phoneDigits),
    },
    employment: {
      companyId: o.companyId,
      departmentId: o.departmentId,
      designationId: o.designationId ?? undefined,
      managerId: o.hiringManagerId,
      employmentType: EMPLOYMENT_TYPE[o.employmentType],
      joiningDate: o.joiningDate,
    },
    experience: { totalExperience: years > 0 ? `${years} years` : '', rows: [] },
    salary: { earnings: salary.earnings, deductions: [], pfFullWage: false, unmapped: salary.unmapped },
  };
}
