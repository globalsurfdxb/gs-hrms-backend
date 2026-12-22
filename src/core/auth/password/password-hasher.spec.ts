import { dummyHash, hashPassword, verifyPassword } from './password-hasher.js';

describe('password hashing (scrypt)', () => {
  it('stores the settings and a fresh salt, never the password', async () => {
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).toMatch(/^scrypt\$15\$8\$3\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('horse');
  });

  it('accepts the password and nothing else', async () => {
    const stored = await hashPassword('correct horse battery');
    await expect(verifyPassword('correct horse battery', stored)).resolves.toBe(true);
    await expect(verifyPassword('correct horse batterY', stored)).resolves.toBe(false);
    await expect(verifyPassword('', stored)).resolves.toBe(false);
  });

  it('treats the same characters typed differently (Unicode forms) as the same password', async () => {
    const stored = await hashPassword('café-au-lait-x');
    await expect(verifyPassword('café-au-lait-x', stored)).resolves.toBe(true);
  });

  it('never matches a value it did not make, or one asking for absurd settings', async () => {
    const stored = await hashPassword('correct horse battery');
    await expect(verifyPassword('correct horse battery', 'plain')).resolves.toBe(false);
    await expect(verifyPassword('correct horse battery', stored.replace('scrypt$15', 'scrypt$30'))).resolves.toBe(
      false,
    );
    await expect(verifyPassword('correct horse battery', stored.replace('scrypt$', 'bcrypt$'))).resolves.toBe(false);
  });

  it('has a dummy hash that matches nothing typed', async () => {
    await expect(verifyPassword('correct horse battery', await dummyHash())).resolves.toBe(false);
    expect(await dummyHash()).toBe(await dummyHash());
  });
});
