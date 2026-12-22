import { randomInt } from 'node:crypto';
import { AppError, forbidden } from '../../../shared/errors/app-error.js';
import { SUPER_ADMIN, assertCanAssign } from '../../iam/role.rules.js';

/* Pure rules for people's own sign-in passwords (until Microsoft sign-in) — no Nest, no Prisma. Rule ids refer to
   docs/modules/platform.md (Auth). Unit-tested in password.rules.spec.ts. */

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

/** BR-AUTH-001: 12 to 128 characters, and not the email address. Spaces are allowed (passphrases). */
export function passwordProblem(password: string, email: string): string | null {
  const length = [...password.normalize('NFKC')].length;
  if (length < PASSWORD_MIN) return `A password needs at least ${PASSWORD_MIN} characters`;
  if (length > PASSWORD_MAX) return `A password can have at most ${PASSWORD_MAX} characters`;
  const lower = password.trim().toLowerCase();
  const address = email.trim().toLowerCase();
  if (lower === address || lower === address.split('@')[0]) return 'A password cannot be the email address';
  return null;
}

export function assertPasswordAllowed(password: string, email: string): void {
  const problem = passwordProblem(password, email);
  if (problem) throw new AppError('account.weak_password', problem, 400);
}

/** No 0/O, 1/l/I: easy to read out and type. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/** BR-AUTH-002: a temporary password the server makes: four groups of four (about 93 bits), e.g. "Kx7p-2mQe-…". */
export function generatePassword(): string {
  const group = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return [group(), group(), group(), group()].join('-');
}

/** BR-AUTH-003: five wrong passwords in a row lock the account for 15 minutes. */
export const LOCK_AFTER = 5;
export const LOCK_MINUTES = 15;

export const isLocked = (lockedUntil: Date | null | undefined, now: Date): boolean =>
  !!lockedUntil && lockedUntil > now;

/** What a wrong password does to the counter: the fifth in a row locks (and starts the count again). */
export function afterFailure(failedCount: number, now: Date): { failedCount: number; lockedUntil: Date | null } {
  const count = failedCount + 1;
  return count >= LOCK_AFTER
    ? { failedCount: 0, lockedUntil: new Date(now.getTime() + LOCK_MINUTES * 60_000) }
    : { failedCount: count, lockedUntil: null };
}

/** The system roles whose accounts hand out the most access. */
export const PRIVILEGED_ROLES = [SUPER_ADMIN, 'HR'] as const;

/** BR-AUTH-004: who may set or remove someone's password. A password is a way into that person's account, so:
    (1) their role may not exceed yours — you hold every permission it has (as BR-IAM-006 for giving a role);
    (2) only a Super Admin does it for a Super Admin or HR account. Your own password is always allowed. */
export function assertMayManagePassword(
  actor: { employeeId: string; roleName: string; permissions: ReadonlySet<string> },
  target: { employeeId: string; role: { name: string; system: boolean; keys: readonly string[] } },
): void {
  if (actor.employeeId === target.employeeId) return;
  const privileged = target.role.system && (PRIVILEGED_ROLES as readonly string[]).includes(target.role.name);
  if (privileged && actor.roleName !== SUPER_ADMIN) {
    throw forbidden('account.privileged_role', `Only a Super Admin can manage the password of a ${target.role.name}`);
  }
  try {
    assertCanAssign(actor.permissions, target.role.keys, []);
  } catch {
    throw forbidden(
      'account.exceeds_own',
      'You can only manage the password of someone whose role does not exceed yours',
    );
  }
}
