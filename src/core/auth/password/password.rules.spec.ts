import { AppError } from '../../../shared/errors/app-error.js';
import {
  LOCK_AFTER,
  LOCK_MINUTES,
  afterFailure,
  assertMayManagePassword,
  generatePassword,
  isLocked,
  passwordProblem,
} from './password.rules.js';

const codeOf = (fn: () => void) => {
  try {
    fn();
  } catch (e) {
    return e instanceof AppError ? e.code : 'other';
  }
  return null;
};

describe('BR-AUTH-001 passwordProblem', () => {
  const email = 'jane.doe@example.com';

  it('takes 12 to 128 characters, spaces included', () => {
    expect(passwordProblem('a'.repeat(11), email)).toMatch(/at least 12/);
    expect(passwordProblem('correct horse battery', email)).toBeNull();
    expect(passwordProblem('a'.repeat(128), email)).toBeNull();
    expect(passwordProblem('a'.repeat(129), email)).toMatch(/at most 128/);
  });

  it('counts characters, not bytes', () => {
    expect(passwordProblem('ü'.repeat(12), email)).toBeNull();
  });

  it('refuses the email address or its name part, in any case', () => {
    expect(passwordProblem('Jane.Doe@Example.com', email)).toMatch(/email/);
    expect(passwordProblem('JANE.DOE@example.com', 'jane.doe@example.com')).toMatch(/email/);
    expect(passwordProblem('jane.doe.smith', 'jane.doe.smith@example.com')).toMatch(/email/);
  });
});

describe('BR-AUTH-002 generatePassword', () => {
  it('makes four groups of four readable characters, different each time', () => {
    const a = generatePassword();
    expect(a).toMatch(/^[A-HJ-NP-Za-km-z2-9]{4}(-[A-HJ-NP-Za-km-z2-9]{4}){3}$/);
    expect(a).not.toMatch(/[01OIl]/);
    expect(generatePassword()).not.toBe(a);
    expect(passwordProblem(a, 'x@example.com')).toBeNull();
  });
});

describe('BR-AUTH-003 lockout', () => {
  const now = new Date('2027-01-05T10:00:00Z');

  it('counts wrong passwords and locks on the fifth for 15 minutes', () => {
    let state = { failedCount: 0, lockedUntil: null as Date | null };
    for (let i = 1; i < LOCK_AFTER; i++) {
      state = afterFailure(state.failedCount, now);
      expect(state).toEqual({ failedCount: i, lockedUntil: null });
    }
    state = afterFailure(state.failedCount, now);
    expect(state.failedCount).toBe(0);
    expect(state.lockedUntil?.getTime()).toBe(now.getTime() + LOCK_MINUTES * 60_000);
  });

  it('is locked only until the time passes', () => {
    expect(isLocked(null, now)).toBe(false);
    expect(isLocked(new Date(now.getTime() + 1000), now)).toBe(true);
    expect(isLocked(new Date(now.getTime() - 1000), now)).toBe(false);
  });
});

describe('BR-AUTH-004 assertMayManagePassword', () => {
  const role = (name: string, keys: string[], system = true) => ({ name, system, keys });
  const actor = (roleName: string, keys: string[], employeeId = 'me') => ({
    employeeId,
    roleName,
    permissions: new Set(keys),
  });

  it('always lets you manage your own password', () => {
    expect(
      codeOf(() =>
        assertMayManagePassword(actor('Employee', []), { employeeId: 'me', role: role('Super Admin', ['x']) }),
      ),
    ).toBeNull();
  });

  it('lets only a Super Admin manage a Super Admin or HR account', () => {
    const hr = actor('HR', ['a', 'b']);
    expect(codeOf(() => assertMayManagePassword(hr, { employeeId: 't', role: role('Super Admin', ['a']) }))).toBe(
      'account.privileged_role',
    );
    expect(codeOf(() => assertMayManagePassword(hr, { employeeId: 't', role: role('HR', ['a']) }))).toBe(
      'account.privileged_role',
    );
    expect(
      codeOf(() => assertMayManagePassword(actor('Super Admin', ['a']), { employeeId: 't', role: role('HR', ['a']) })),
    ).toBeNull();
  });

  it('treats a custom role named HR like any custom role', () => {
    expect(
      codeOf(() =>
        assertMayManagePassword(actor('Office Admin', ['a']), { employeeId: 't', role: role('HR', ['a'], false) }),
      ),
    ).toBeNull();
  });

  it('refuses someone whose role has permissions you do not', () => {
    const office = actor('Office Admin', ['a']);
    expect(
      codeOf(() => assertMayManagePassword(office, { employeeId: 't', role: role('Recruiter', ['a', 'b']) })),
    ).toBe('account.exceeds_own');
    expect(
      codeOf(() => assertMayManagePassword(office, { employeeId: 't', role: role('Employee', ['a']) })),
    ).toBeNull();
  });
});
