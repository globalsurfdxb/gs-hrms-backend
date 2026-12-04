import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';

/* Writes for Onboarding (O1b): the employee record and everything it was submitted with, inside the transaction
   Onboarding opens (decided D8: direct calls through employees.public.ts). Audit rows name what changed, never values. */

type Tx = Prisma.TransactionClient;
type Row<T> = Omit<T, 'employeeId' | 'position' | 'id'>;

/** The employee's own columns (status, role and code are set here, not by the caller). */
export interface EmployeeColumns {
  fullName: string;
  email: string;
  locationId: string;
  companyId: string;
  departmentId: string | null;
  designationId: string | null;
  reportingManagerId: string | null;
  employmentType: 'PERMANENT' | 'CONTRACT' | 'PROBATION';
  dateOfJoining: Date;
}

export interface EmployeeRecordWrite {
  employee: EmployeeColumns;
  profile: Omit<Prisma.EmployeeProfileUncheckedCreateInput, 'employeeId' | 'updatedAt'>;
  emergencyContacts: Row<Prisma.EmergencyContactUncheckedCreateInput>[];
  experience: Row<Prisma.WorkExperienceUncheckedCreateInput>[];
  education: Row<Prisma.EducationUncheckedCreateInput>[];
  family: Row<Prisma.FamilyMemberUncheckedCreateInput>[];
  /** Every column (null where not given): a resubmit replaces the whole row. Encrypted columns hold cipher text. */
  identityBank: Omit<Prisma.EmployeeIdentityBankUncheckedCreateInput, 'employeeId' | 'updatedAt'>;
  salary: { kind: 'EARNING' | 'DEDUCTION'; label: string; amount: string }[];
}

const numbered = <T>(rows: T[], employeeId: string) => rows.map((r, position) => ({ ...r, employeeId, position }));
const AUDIT = { module: 'Employee', entityType: 'employee' } as const;

@Injectable()
export class OnboardingWriterRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async emailTaken(email: string, exceptEmployeeId?: string): Promise<boolean> {
    const row = await this.prisma.employee.findUnique({ where: { email }, select: { id: true } });
    return !!row && row.id !== exceptEmployeeId;
  }

  /** The built-in Employee role every joiner starts with (D6). */
  async employeeRoleId(): Promise<string> {
    const r = await this.prisma.role.findFirstOrThrow({
      where: { name: 'Employee', system: true },
      select: { id: true },
    });
    return r.id;
  }

  /** BR-ONB-011: the next free GS-NNN from the sequence. A code already taken (created by hand or by the seed after the
      sequence started) moves the sequence past the highest code and takes the next one. */
  private async nextCode(tx: Tx): Promise<string> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('employee_code_seq') AS n`;
      const code = `GS-${String(n).padStart(3, '0')}`;
      if (!(await tx.employee.findUnique({ where: { employeeCode: code }, select: { id: true } }))) return code;
      await tx.$queryRaw`
        SELECT setval('employee_code_seq', (
          SELECT max(substring(employee_code FROM 4)::int) FROM employees WHERE employee_code ~ '^GS-[0-9]{1,5}$'
        ))`;
    }
    throw conflict('employee.code_unavailable', 'No free employee code. Try again.');
  }

  /** A new employee, status ONBOARDING, role Employee, with every part of the record and one audit row. */
  async create(tx: Tx, w: EmployeeRecordWrite, roleId: string, actor: AuditActor) {
    const employeeCode = await this.nextCode(tx);
    try {
      const e = await tx.employee.create({
        data: { ...w.employee, employeeCode, roleId, employmentStatus: 'ONBOARDING' },
        select: { id: true, employeeCode: true },
      });
      await this.writeParts(tx, e.id, w);
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: 'employee.created',
          entityId: e.id,
          after: { employeeCode, status: 'ONBOARDING', locationId: w.employee.locationId, source: 'onboarding' },
        },
        tx,
      );
      return e;
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw conflict('employee.email_taken', 'Another employee already has this work email');
      }
      throw err;
    }
  }

  /** A resubmit: the employee (still ONBOARDING) gets the corrected record — every part replaced. */
  async replace(tx: Tx, employeeId: string, w: EmployeeRecordWrite, actor: AuditActor) {
    try {
      const { count } = await tx.employee.updateMany({
        where: { id: employeeId, employmentStatus: 'ONBOARDING' },
        data: w.employee,
      });
      if (count === 0) throw conflict('employee.not_onboarding', 'This employee is no longer being onboarded');
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw conflict('employee.email_taken', 'Another employee already has this work email');
      }
      throw err;
    }
    await tx.emergencyContact.deleteMany({ where: { employeeId } });
    await tx.workExperience.deleteMany({ where: { employeeId } });
    await tx.education.deleteMany({ where: { employeeId } });
    await tx.familyMember.deleteMany({ where: { employeeId } });
    await tx.salaryComponent.deleteMany({ where: { employeeId } });
    await tx.employeeProfile.deleteMany({ where: { employeeId } });
    await tx.employeeIdentityBank.deleteMany({ where: { employeeId } });
    await this.writeParts(tx, employeeId, w);
    await this.audit.record(
      {
        ...AUDIT,
        actor,
        action: 'employee.onboarding_record_replaced',
        entityId: employeeId,
        after: { source: 'onboarding' },
      },
      tx,
    );
  }

  /** D2 / D6: the employee becomes ACTIVE with the requested role; a role change ends their sessions. */
  async activate(tx: Tx, employeeId: string, roleId: string, actor: AuditActor) {
    const before = await tx.employee.findUniqueOrThrow({
      where: { id: employeeId },
      select: { employmentStatus: true, roleId: true, role: { select: { name: true } } },
    });
    if (before.employmentStatus !== 'ONBOARDING') {
      throw conflict('employee.not_onboarding', 'This employee is no longer being onboarded');
    }
    const after = await tx.employee.update({
      where: { id: employeeId },
      data: { employmentStatus: 'ACTIVE', roleId },
      select: { role: { select: { name: true } } },
    });
    let sessionsRevoked = 0;
    if (before.roleId !== roleId) {
      ({ count: sessionsRevoked } = await tx.session.updateMany({
        where: { employeeId, revokedAt: null },
        data: { revokedAt: new Date() },
      }));
    }
    await this.audit.record(
      {
        ...AUDIT,
        actor,
        action: 'employee.activated',
        entityId: employeeId,
        before: { status: 'ONBOARDING', role: before.role.name },
        after: { status: 'ACTIVE', role: after.role.name, sessionsRevoked },
      },
      tx,
    );
  }

  private async writeParts(tx: Tx, employeeId: string, w: EmployeeRecordWrite) {
    await tx.employeeProfile.create({ data: { employeeId, ...w.profile } });
    if (w.emergencyContacts.length) {
      await tx.emergencyContact.createMany({ data: numbered(w.emergencyContacts, employeeId) });
    }
    if (w.experience.length) await tx.workExperience.createMany({ data: numbered(w.experience, employeeId) });
    if (w.education.length) await tx.education.createMany({ data: numbered(w.education, employeeId) });
    if (w.family.length) await tx.familyMember.createMany({ data: numbered(w.family, employeeId) });
    await tx.employeeIdentityBank.create({ data: { employeeId, ...w.identityBank } });
    const byKind = (k: 'EARNING' | 'DEDUCTION') =>
      w.salary.filter((l) => l.kind === k).map((l, position) => ({ ...l, employeeId, position }));
    const rows = [...byKind('EARNING'), ...byKind('DEDUCTION')];
    if (rows.length) await tx.salaryComponent.createMany({ data: rows });
  }
}
