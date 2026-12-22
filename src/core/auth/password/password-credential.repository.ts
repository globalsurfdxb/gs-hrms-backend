import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../audit/audit.service.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { afterFailure } from './password.rules.js';

const ACCOUNT = {
  id: true,
  employeeCode: true,
  fullName: true,
  email: true,
  entraObjectId: true,
  employmentStatus: true,
} as const;

/* People's own sign-in passwords (password_credentials). Core may not import modules, so it keeps its own narrow
   queries on the employee table, as IdentityRepository does. Every change writes the audit row and ends the person's
   sessions in the same transaction. The hash never leaves this file except to be checked. */
@Injectable()
export class PasswordCredentialRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The account for a sign-in, with its password state. Emails are stored lower-case. */
  forSignIn(email: string) {
    return this.prisma.employee.findUnique({
      where: { email: email.toLowerCase() },
      select: {
        ...ACCOUNT,
        passwordCredential: { select: { id: true, passwordHash: true, failedCount: true, lockedUntil: true } },
      },
    });
  }

  /** A wrong password: counted under a row lock (parallel attempts cannot skip the lock); the fifth locks. Returns
      whether this one locked the account. */
  recordFailure(credentialId: string, now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ failed_count: number }[]>`
        SELECT failed_count FROM password_credentials WHERE id = ${credentialId}::uuid FOR UPDATE`;
      if (!row) return false;
      const next = afterFailure(row.failed_count, now);
      await tx.passwordCredential.update({ where: { id: credentialId }, data: next });
      return next.lockedUntil !== null;
    });
  }

  recordSuccess(credentialId: string, now: Date) {
    return this.prisma.passwordCredential.update({
      where: { id: credentialId },
      data: { failedCount: 0, lockedUntil: null, lastSignInAt: now },
    });
  }

  /** Everyone who has a password, by name. */
  list() {
    return this.prisma.passwordCredential.findMany({
      select: {
        setAt: true,
        lockedUntil: true,
        lastSignInAt: true,
        employee: {
          select: {
            employeeCode: true,
            fullName: true,
            email: true,
            employmentStatus: true,
            role: { select: { name: true } },
          },
        },
      },
      orderBy: { employee: { fullName: 'asc' } },
      take: 1000,
    });
  }

  /** Whose password is being managed: their role with its permission keys (for BR-AUTH-004). */
  target(employeeCode: string) {
    return this.prisma.employee.findUnique({
      where: { employeeCode },
      select: {
        id: true,
        employeeCode: true,
        fullName: true,
        email: true,
        employmentStatus: true,
        role: { select: { name: true, system: true, permissions: { select: { key: true } } } },
        passwordCredential: { select: { id: true } },
      },
    });
  }

  /** Sets or replaces the password; clears any lock; ends the person's sessions (except `keepSessionId`, the caller's
      own when they change their own password). Inside `inTx` when given (a new account: the employee and the password
      commit together), else in its own transaction. */
  setPassword(
    employeeId: string,
    passwordHash: string,
    actor: AuditActor,
    keepSessionId?: string,
    inTx?: Prisma.TransactionClient,
  ) {
    const run = async (tx: Prisma.TransactionClient) => {
      const now = new Date();
      const before = await tx.passwordCredential.findUnique({ where: { employeeId }, select: { id: true } });
      const saved = await tx.passwordCredential.upsert({
        where: { employeeId },
        create: { employeeId, passwordHash, setAt: now },
        update: { passwordHash, setAt: now, failedCount: 0, lockedUntil: null },
        select: { setAt: true },
      });
      const sessions = await tx.session.updateMany({
        where: { employeeId, revokedAt: null, ...(keepSessionId ? { id: { not: keepSessionId } } : {}) },
        data: { revokedAt: now },
      });
      await this.audit.record(
        {
          actor,
          module: 'Security',
          action: before ? 'auth.password_reset' : 'auth.password_set',
          entityType: 'employee',
          entityId: employeeId,
          after: { sessionsEnded: sessions.count },
        },
        tx,
      );
      return { setAt: saved.setAt, sessionsEnded: sessions.count };
    };
    return inTx ? run(inTx) : this.prisma.$transaction(run);
  }

  /** Removes the password (no more password sign-in) and ends the person's sessions. False when there was none. */
  remove(employeeId: string, actor: AuditActor, keepSessionId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const gone = await tx.passwordCredential.deleteMany({ where: { employeeId } });
      if (!gone.count) return null;
      const sessions = await tx.session.updateMany({
        where: { employeeId, revokedAt: null, ...(keepSessionId ? { id: { not: keepSessionId } } : {}) },
        data: { revokedAt: now },
      });
      await this.audit.record(
        {
          actor,
          module: 'Security',
          action: 'auth.password_removed',
          entityType: 'employee',
          entityId: employeeId,
          after: { sessionsEnded: sessions.count },
        },
        tx,
      );
      return { sessionsEnded: sessions.count };
    });
  }
}
