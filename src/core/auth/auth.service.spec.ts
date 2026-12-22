import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import type { AuditService } from '../audit/audit.service.js';
import { AuthService } from './auth.service.js';
import type { IdentityRepository } from './identity.repository.js';
import type { PasswordCredentialRepository } from './password/password-credential.repository.js';
import type { SessionService } from './session/session.service.js';

/* The AUTH_DEMO_ACCOUNTS switch. Env values are read once per app, so the e2e tests (demo accounts on) cannot turn it
   off; this checks the switch with stand-ins. */
describe('AuthService demo accounts switch', () => {
  const demoRow = {
    employeeCode: 'GS-120',
    fullName: 'Demo',
    email: 'gs-120@hrms.local',
    role: { name: 'Super Admin' },
  };
  const demoAccount = {
    id: 'e1',
    employeeCode: 'GS-120',
    fullName: 'Demo',
    email: 'gs-120@hrms.local',
    entraObjectId: null,
    employmentStatus: 'ACTIVE' as const,
  };

  function service(demoAccounts: boolean) {
    const identities = {
      devPersonas: vi.fn().mockResolvedValue([demoRow]),
      findByEmail: vi.fn().mockResolvedValue(demoAccount),
    };
    const passwords = { forSignIn: vi.fn().mockResolvedValue(null), recordFailure: vi.fn(), recordSuccess: vi.fn() };
    const sessions = { create: vi.fn().mockResolvedValue('token') };
    const audit = { record: vi.fn().mockResolvedValue(undefined) };
    const values: Partial<Env> = { AUTH_DEMO_ACCOUNTS: demoAccounts, DEV_LOGIN_PASSWORD: 'demo1234' };
    const config = { get: (key: keyof Env) => values[key] };
    const auth = new AuthService(
      identities as unknown as IdentityRepository,
      sessions as unknown as SessionService,
      audit as unknown as AuditService,
      config as unknown as ConfigService<Env, true>,
      passwords as unknown as PasswordCredentialRepository,
    );
    return { auth, identities, passwords, sessions, audit };
  }

  it('on: lists the demo accounts and lets them in with the shared password', async () => {
    const { auth, sessions, passwords } = service(true);
    expect(await auth.devPersonas()).toEqual([
      { employeeCode: 'GS-120', fullName: 'Demo', email: 'gs-120@hrms.local', role: 'Super Admin' },
    ]);
    await expect(auth.passwordSignIn('GS-120@hrms.local', 'demo1234', {})).resolves.toBe('token');
    expect(sessions.create).toHaveBeenCalledWith('e1', 'DEV', {});
    expect(passwords.forSignIn).not.toHaveBeenCalled();
  });

  it('off: no demo list, and the shared password no longer works', async () => {
    const { auth, identities, sessions, passwords, audit } = service(false);
    expect(await auth.devPersonas()).toEqual([]);
    expect(identities.devPersonas).not.toHaveBeenCalled();

    await expect(auth.passwordSignIn('gs-120@hrms.local', 'demo1234', {})).rejects.toMatchObject({
      code: 'auth.invalid_credentials',
      status: 401,
    });
    expect(passwords.forSignIn).toHaveBeenCalledWith('gs-120@hrms.local');
    expect(sessions.create).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.sign_in_failed', after: { reason: 'no_account', method: 'PASSWORD' } }),
    );
  });
});
