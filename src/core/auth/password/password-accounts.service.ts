import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { actorOf, type AuditActor } from '../../audit/audit.service.js';
import { AppError, conflict, notFound } from '../../../shared/errors/app-error.js';
import type { AuthUser } from '../auth-user.js';
import { DEMO_EMAIL_DOMAIN } from '../identity.repository.js';
import { maySignIn } from '../sign-in-status.js';
import type {
  PasswordAccountResponse,
  RemovePasswordResponse,
  SetPasswordDto,
  SetPasswordResponse,
} from './accounts.dto.js';
import { PasswordCredentialRepository } from './password-credential.repository.js';
import { hashPassword } from './password-hasher.js';
import { assertMayManagePassword, assertPasswordAllowed, generatePassword, isLocked } from './password.rules.js';

/* Admins give people their own sign-in password (until Microsoft sign-in): list, set or reset, remove. The password is
   never stored or logged in plain text; a generated one is returned once. Changing it ends the person's sessions. The
   employee records themselves are made elsewhere (onboarding, or POST /api/accounts in the employees module, which
   uses the three "new account" methods below). */
@Injectable()
export class PasswordAccountsService {
  constructor(private readonly repo: PasswordCredentialRepository) {}

  async list(): Promise<PasswordAccountResponse[]> {
    const now = new Date();
    const rows = await this.repo.list();
    return rows.map((r) => ({
      employeeCode: r.employee.employeeCode,
      fullName: r.employee.fullName,
      email: r.employee.email,
      role: r.employee.role.name,
      employmentStatus: r.employee.employmentStatus,
      passwordSetAt: r.setAt.toISOString(),
      lastSignInAt: r.lastSignInAt?.toISOString() ?? null,
      locked: isLocked(r.lockedUntil, now),
      lockedUntil: isLocked(r.lockedUntil, now) ? r.lockedUntil!.toISOString() : null,
    }));
  }

  /** Sets or resets someone's password (BR-AUTH-001/002/004). */
  async setPassword(employeeCode: string, dto: SetPasswordDto, user: AuthUser): Promise<SetPasswordResponse> {
    const target = await this.managed(employeeCode, user);
    if (!maySignIn(target.employmentStatus)) {
      throw conflict('account.not_active', 'Only an active employee can have a sign-in password');
    }
    const generated = dto.password === undefined ? generatePassword() : null;
    const password = generated ?? dto.password!;
    assertPasswordAllowed(password, target.email);
    const hash = await hashPassword(password);
    const self = target.id === user.employeeId;
    const saved = await this.repo.setPassword(target.id, hash, actorOf(user), self ? user.sessionId : undefined);
    return {
      employeeCode: target.employeeCode,
      fullName: target.fullName,
      email: target.email,
      generatedPassword: generated,
      passwordSetAt: saved.setAt.toISOString(),
      sessionsEnded: saved.sessionsEnded,
    };
  }

  /** Stops password sign-in for someone and ends their sessions. */
  async remove(employeeCode: string, user: AuthUser): Promise<RemovePasswordResponse> {
    const target = await this.managed(employeeCode, user);
    const self = target.id === user.employeeId;
    const done = await this.repo.remove(target.id, actorOf(user), self ? user.sessionId : undefined);
    if (!done) throw new AppError('account.no_password', 'This person has no sign-in password', 404);
    return { employeeCode: target.employeeCode, sessionsEnded: done.sessionsEnded };
  }

  /** New account (POST /api/accounts): may the caller give someone this role and a password? BR-AUTH-004 — the role
      may not exceed theirs (BR-IAM-006), and only a Super Admin makes a Super Admin or HR account. */
  assertMayCreateAccount(user: AuthUser, role: { name: string; system: boolean; keys: readonly string[] }): void {
    assertMayManagePassword(user, { employeeId: '', role });
  }

  /** New account: the password (given, or generated — BR-AUTH-002), checked (BR-AUTH-001) and hashed before anything
      is written. `generated` is the one to show the admin once; null when they gave one. */
  async newAccountPassword(password: string | undefined, email: string) {
    const generated = password === undefined ? generatePassword() : null;
    const plain = generated ?? password!;
    assertPasswordAllowed(plain, email);
    return { hash: await hashPassword(plain), generated };
  }

  /** New account: saves the hash inside the caller's transaction, with its audit row (auth.password_set). */
  saveNewAccountPassword(tx: Prisma.TransactionClient, employeeId: string, hash: string, actor: AuditActor) {
    return this.repo.setPassword(employeeId, hash, actor, undefined, tx);
  }

  /** The person, if the caller may manage their password. Demo accounts keep the shared demo password. */
  private async managed(employeeCode: string, user: AuthUser) {
    const target = await this.repo.target(employeeCode.trim().toUpperCase());
    if (!target) throw notFound('employee');
    if (target.email.endsWith(`@${DEMO_EMAIL_DOMAIN}`)) {
      throw conflict('account.demo_account', 'Demo accounts sign in with the shared demo password, not their own');
    }
    assertMayManagePassword(user, {
      employeeId: target.id,
      role: { name: target.role.name, system: target.role.system, keys: target.role.permissions.map((p) => p.key) },
    });
    return target;
  }
}
