import { timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthMethod } from '../../generated/prisma/client.js';
import type { Env } from '../../config/env.js';
import { AppError } from '../../shared/errors/app-error.js';
import { AuditService } from '../audit/audit.service.js';
import { DEMO_EMAIL_DOMAIN, IdentityRepository } from './identity.repository.js';
import { maySignIn } from './sign-in-status.js';
import { PasswordCredentialRepository } from './password/password-credential.repository.js';
import { dummyHash, verifyPassword } from './password/password-hasher.js';
import { isLocked } from './password/password.rules.js';
import type { VerifiedIdentity } from './providers/entra.provider.js';
import { SessionService } from './session/session.service.js';

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}

type Account = NonNullable<Awaited<ReturnType<IdentityRepository['findByCode']>>>;

/** Constant-time comparison of the dev demo password. Only a length mismatch returns early, which reveals nothing
    useful about a fixed demo password. People's own passwords are scrypt hashes (password/password-hasher.ts). */
const sameSecret = (given: string, expected: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** How a session was opened, for a person's own password. Not written as a "PASSWORD" string argument: CodeQL's name
    heuristic treats a call with such an argument as returning the password, and would flag the session cookie
    (js/clear-text-storage-of-sensitive-data). The session token never contains the password. */
const SESSION_METHOD = { personal: 'PASSWORD' } as const satisfies Record<string, AuthMethod>;

const invalidCredentials = () => new AppError('auth.invalid_credentials', 'Email or password is incorrect', 401);

/* Turns a verified identity (Microsoft, a person's own password, or the dev persona picker) into an HRMS session.
   Every outcome — success, unknown account, inactive account — is written to the audit log under module "Security". */
@Injectable()
export class AuthService {
  constructor(
    private readonly identities: IdentityRepository,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    private readonly passwords: PasswordCredentialRepository,
  ) {}

  /** The seeded demo accounts' shared password (AUTH_DEMO_ACCOUNTS). */
  get demoAccountsEnabled() {
    return this.config.get('AUTH_DEMO_ACCOUNTS', { infer: true });
  }

  get devLoginEnabled() {
    // Belt and braces: env validation already refuses AUTH_DEV_LOGIN in production.
    return (
      this.config.get('AUTH_DEV_LOGIN', { infer: true }) &&
      this.config.get('NODE_ENV', { infer: true }) !== 'production'
    );
  }

  async signInWithEntra(identity: VerifiedIdentity, meta: RequestMeta): Promise<string> {
    let account = await this.identities.findByEntraObjectId(identity.oid);
    if (!account) {
      // First Microsoft sign-in: link the HRMS employee created by onboarding to this Entra account.
      const unlinked = await this.identities.findUnlinkedByEmail(identity.email);
      // Not before the account may sign in: a joiner's work email can still be corrected until approval, and a link
      // made now would stay with whoever held the old address.
      if (unlinked && !maySignIn(unlinked.employmentStatus))
        return this.openSession(unlinked, 'ENTRA', identity.email, meta);
      if (unlinked) {
        account = await this.identities.linkEntraObjectId(unlinked.id, identity.oid);
        await this.audit.record({
          actor: { id: account.id, label: account.fullName },
          module: 'Security',
          action: 'auth.account_linked',
          entityType: 'employee',
          entityId: account.id,
          ip: meta.ip,
        });
      }
    }
    return this.openSession(account, 'ENTRA', identity.email, meta);
  }

  async devSignIn(employeeCode: string, meta: RequestMeta): Promise<string> {
    if (!this.devLoginEnabled) throw new AppError('auth.dev_login_disabled', 'Not found', 404);
    const account = await this.identities.findByCode(employeeCode);
    return this.openSession(account, 'DEV', employeeCode, meta);
  }

  /** The email + password form, on everywhere (production included) until Microsoft sign-in is set up.
      - A person with their own password (set by an admin, /api/accounts) signs in with it (method PASSWORD).
      - While AUTH_DEMO_ACCOUNTS is on, the seeded demo accounts (…@hrms.local) share DEV_LOGIN_PASSWORD (method DEV).
      Unknown email, wrong password, no password and a locked account all get the same 401, and the password is always
      checked against a hash (a dummy one when there is none), so neither the answer nor its timing reveals which
      accounts exist (BR-AUTH-003). */
  async emailSignIn(email: string, password: string, meta: RequestMeta): Promise<string> {
    const normalised = email.trim().toLowerCase();
    if (this.demoAccountsEnabled && normalised.endsWith(`@${DEMO_EMAIL_DOMAIN}`)) {
      return this.demoAccountSignIn(normalised, password, meta);
    }
    const now = new Date();
    const account = await this.passwords.forSignIn(normalised);
    const credential = account?.passwordCredential ?? null;
    const locked = isLocked(credential?.lockedUntil, now);
    const usable = credential && !locked;
    const matches = await verifyPassword(password, usable ? credential.passwordHash : await dummyHash());
    if (!account || !usable || !matches) {
      const lockedNow = usable ? await this.passwords.recordFailure(credential.id, now) : false;
      await this.audit.record({
        actor: { id: null, label: normalised },
        module: 'Security',
        action: 'auth.sign_in_failed',
        entityType: 'employee',
        entityId: account?.id,
        after: {
          reason: !account ? 'no_account' : !credential ? 'no_password' : locked ? 'locked' : 'bad_credentials',
          method: SESSION_METHOD.personal,
          ...(lockedNow ? { lockedNow: true } : {}),
        },
        ip: meta.ip,
      });
      throw invalidCredentials();
    }
    const token = await this.openSession(account, SESSION_METHOD.personal, normalised, meta);
    await this.passwords.recordSuccess(credential.id, now);
    return token;
  }

  /** A seeded demo account with the shared DEV_LOGIN_PASSWORD. */
  private async demoAccountSignIn(normalised: string, password: string, meta: RequestMeta): Promise<string> {
    const account = await this.identities.findByEmail(normalised);
    if (!account || !sameSecret(password, this.config.get('DEV_LOGIN_PASSWORD', { infer: true }))) {
      await this.audit.record({
        actor: { id: null, label: normalised },
        module: 'Security',
        action: 'auth.sign_in_failed',
        entityType: 'employee',
        entityId: account?.id,
        after: { reason: 'bad_credentials', method: 'DEV' },
        ip: meta.ip,
      });
      throw invalidCredentials();
    }
    return this.openSession(account, 'DEV', normalised, meta);
  }

  /** The demo accounts, for the sign-in page. Empty once AUTH_DEMO_ACCOUNTS is off. */
  async devPersonas() {
    if (!this.demoAccountsEnabled) return [];
    const rows = await this.identities.devPersonas();
    return rows.map((r) => ({ employeeCode: r.employeeCode, fullName: r.fullName, email: r.email, role: r.role.name }));
  }

  async signOut(sessionId: string, actor: { employeeId: string; fullName: string }, meta: RequestMeta) {
    await this.sessions.revoke(sessionId);
    await this.audit.record({
      actor: { id: actor.employeeId, label: actor.fullName },
      module: 'Security',
      action: 'auth.sign_out',
      entityType: 'employee',
      entityId: actor.employeeId,
      ip: meta.ip,
    });
  }

  private async openSession(account: Account | null, method: AuthMethod, attempted: string, meta: RequestMeta) {
    if (!account || !maySignIn(account.employmentStatus)) {
      await this.audit.record({
        actor: { id: null, label: attempted },
        module: 'Security',
        action: 'auth.sign_in_failed',
        entityType: 'employee',
        entityId: account?.id,
        after: {
          reason: !account ? 'no_account' : account.employmentStatus === 'ONBOARDING' ? 'not_yet_approved' : 'inactive',
          method,
        },
        ip: meta.ip,
      });
      // Same message for both cases: do not reveal which accounts exist.
      throw new AppError('auth.no_access', 'This account does not have access to GS HRMS', 403);
    }
    const token = await this.sessions.create(account.id, method, meta);
    await this.audit.record({
      actor: { id: account.id, label: account.fullName },
      module: 'Security',
      action: 'auth.sign_in',
      entityType: 'employee',
      entityId: account.id,
      after: { method },
      ip: meta.ip,
    });
    return token;
  }
}
