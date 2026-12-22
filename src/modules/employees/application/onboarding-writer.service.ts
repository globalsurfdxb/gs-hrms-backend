import { Injectable } from '@nestjs/common';
import type { AuditActor } from '../../../core/audit/audit.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { FieldCipher } from '../../../shared/crypto/field-cipher.js';
import { todayIn } from '../../../shared/time/calendar-day.js';
import {
  checkNewEmployee,
  normaliseIdentityBank,
  salaryLines,
  type NewEmployee,
} from '../domain/new-employee.rules.js';
import { ibanOk, SECRET_FIELDS, type SecretField } from '../domain/identity-bank.rules.js';
import type { ProfileProblem } from '../domain/profile.rules.js';
import { fromMinor } from '../domain/salary.rules.js';
import { EmploymentRepository } from '../infrastructure/employment.repository.js';
import {
  OnboardingWriterRepository,
  type EmployeeRecordWrite,
} from '../infrastructure/onboarding-writer.repository.js';

/* The employees module's write service for Onboarding (O1b; spec onboarding-offboarding.md §3, decided D8): the only
   way another module creates or completes an employee. Every rule the employees pages apply is applied here too
   (`checkNewEmployee`); the caller adds its own required fields. Writes run inside the transaction the caller opened,
   so the employee, the onboarding case and the offer link commit together. */

export type { NewEmployee } from '../domain/new-employee.rules.js';
export type EmployeeProblem = ProfileProblem;

const ENC_COLUMN: Record<SecretField, string> = {
  passportNumber: 'passportNumberEnc',
  emiratesId: 'emiratesIdEnc',
  aadhaar: 'aadhaarEnc',
  pan: 'panEnc',
  uan: 'uanEnc',
  accountNumber: 'accountNumberEnc',
};
const DAY_COLUMNS = ['passportExpiry', 'emiratesIdExpiry', 'visaExpiry', 'labourCardIssue', 'labourCardExpiry'];
const day = (v: string | null | undefined) => (v ? new Date(`${v}T00:00:00Z`) : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A well-formed id no record has (the nil UUID). */
const NO_ID = '00000000-0000-0000-0000-000000000000';

@Injectable()
export class EmployeesOnboardingWriter {
  constructor(
    private readonly repo: OnboardingWriterRepository,
    private readonly employment: EmploymentRepository,
    private readonly cipher: FieldCipher,
  ) {}

  /** Every problem with the record (empty = it can be written). `employeeId`: the employee a resubmit replaces. */
  async problems(e: NewEmployee, employeeId?: string): Promise<EmployeeProblem[]> {
    // Ids come from a draft saved leniently: one that is not a UUID is looked up as one that matches nothing, so it is
    // reported as "does not exist" rather than failing the query.
    const id = (v: string) => (UUID.test(v) ? v : NO_ID);
    const lookup = await this.employment.lookup({
      locationId: e.locationId,
      companyId: id(e.companyId),
      departmentId: e.departmentId && id(e.departmentId),
      designationId: e.designationId && id(e.designationId),
      reportingManagerId: e.reportingManagerId && id(e.reportingManagerId),
    });
    const template = lookup.names.template;
    if (!template || !lookup.names.timezone) return [{ field: 'locationId', message: 'Work location does not exist' }];
    return checkNewEmployee(
      { ...e, email: e.email.trim().toLowerCase() },
      {
        template,
        today: todayIn(lookup.names.timezone),
        seating: lookup.names.seating ?? [],
        facts: lookup,
        emailTaken: await this.repo.emailTaken(e.email.trim().toLowerCase(), employeeId),
        employeeId,
      },
    );
  }

  /** The UAE IBAN rule (AE + 21 digits, mod-97) the employee pages apply — for onboarding's joining form (O2), which
      checks the joiner's answers before they reach a case. */
  ibanOk(iban: string): boolean {
    return ibanOk(iban);
  }

  /** The built-in Employee role (what a joiner has until approval, D6). */
  employeeRoleId(): Promise<string> {
    return this.repo.employeeRoleId();
  }

  /** Creates the employee (status ONBOARDING, role Employee, code GS-NNN) inside `tx`. Check `problems` first. */
  async create(e: NewEmployee, actor: AuditActor, tx: Prisma.TransactionClient) {
    return this.repo.create(tx, this.toWrite(e), await this.repo.employeeRoleId(), actor);
  }

  /** Replaces the record of an employee still ONBOARDING (a resubmit), inside `tx`. */
  replace(employeeId: string, e: NewEmployee, actor: AuditActor, tx: Prisma.TransactionClient) {
    return this.repo.replace(tx, employeeId, this.toWrite(e), actor);
  }

  /** Approval (D2/D6): ACTIVE with the requested role, inside `tx`. */
  activate(employeeId: string, roleId: string, actor: AuditActor, tx: Prisma.TransactionClient) {
    return this.repo.activate(tx, employeeId, roleId, actor);
  }

  private toWrite(e: NewEmployee): EmployeeRecordWrite {
    const ib = normaliseIdentityBank(e.identityBank);
    const identityBank: Record<string, string | Date | null> = {};
    for (const [field, value] of Object.entries(ib) as [string, string][]) {
      if ((SECRET_FIELDS as readonly string[]).includes(field)) {
        identityBank[ENC_COLUMN[field as SecretField]] = this.cipher.encrypt(value);
      } else if (DAY_COLUMNS.includes(field)) identityBank[field] = day(value);
      else identityBank[field] = value;
    }
    const money = (kind: 'EARNING' | 'DEDUCTION', lines: NewEmployee['salary']['earnings']) =>
      (salaryLines(lines) ?? []).map((l) => ({ kind, label: l.label, amount: fromMinor(l.minor) }));
    const p = e.profile;
    return {
      employee: {
        fullName: e.fullName.trim(),
        email: e.email.trim().toLowerCase(),
        locationId: e.locationId,
        companyId: e.companyId,
        departmentId: e.departmentId,
        designationId: e.designationId,
        reportingManagerId: e.reportingManagerId,
        employmentType: e.employmentType,
        dateOfJoining: new Date(`${e.dateOfJoining}T00:00:00Z`),
      },
      profile: { ...p, dateOfBirth: day(p.dateOfBirth), probationEnd: day(p.probationEnd) },
      emergencyContacts: e.emergencyContacts,
      experience: e.experience.map((x) => ({ ...x, fromDate: day(x.fromDate), toDate: day(x.toDate) })),
      education: e.education,
      family: e.family.map((f) => ({ ...f, dateOfBirth: day(f.dateOfBirth) })),
      identityBank: identityBank as EmployeeRecordWrite['identityBank'],
      salary: [...money('EARNING', e.salary.earnings), ...money('DEDUCTION', e.salary.deductions)],
    };
  }
}
