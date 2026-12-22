import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';
import { nextEmployeeCode } from './employee-code.js';

export interface NewAccountWrite {
  fullName: string;
  email: string;
  roleId: string;
  locationId: string;
  companyId: string;
  departmentId: string | null;
  designationId: string | null;
  reportingManagerId: string | null;
  employmentType: 'PERMANENT' | 'CONTRACT' | 'PROBATION';
  dateOfJoining: Date;
}

/* New sign-in accounts (POST /api/accounts, BR-EMP-012): the employee, ACTIVE at once, and — through the callback, in the
   same transaction — the password core keeps (password_credentials). One audit row here (employee.created); core
   writes its own (auth.password_set). Neither names the password. */
@Injectable()
export class NewAccountsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The role to give, with its permission keys (BR-AUTH-004 compares them with the caller's). */
  role(roleId: string) {
    return this.prisma.role.findUnique({
      where: { id: roleId },
      select: { id: true, name: true, system: true, permissions: { select: { key: true } } },
    });
  }

  async emailTaken(email: string): Promise<boolean> {
    return !!(await this.prisma.employee.findUnique({ where: { email }, select: { id: true } }));
  }

  /** Creates the employee (next GS-NNN, ACTIVE), audits it, then runs `then` (the password) in the same transaction. */
  async create(
    w: NewAccountWrite,
    roleName: string,
    actor: AuditActor,
    then: (tx: Prisma.TransactionClient, employeeId: string) => Promise<unknown>,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const employeeCode = await nextEmployeeCode(tx);
        const e = await tx.employee.create({
          data: { ...w, employeeCode, employmentStatus: 'ACTIVE' },
          select: { id: true, employeeCode: true, fullName: true, email: true },
        });
        await this.audit.record(
          {
            module: 'Employee',
            entityType: 'employee',
            actor,
            action: 'employee.created',
            entityId: e.id,
            after: { employeeCode, status: 'ACTIVE', role: roleName, locationId: w.locationId, source: 'accounts' },
          },
          tx,
        );
        await then(tx, e.id);
        return e;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw conflict('employee.email_taken', 'Another employee already has this work email');
      }
      throw err;
    }
  }
}
