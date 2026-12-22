import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/* People's sign-in passwords (until Microsoft sign-in): salted scrypt from Node's crypto, no extra package. Settings
   from the OWASP Password Storage Cheat Sheet's scrypt list (N=2^15, r=8, p=3: about 32 MiB per check, light enough for
   a small server). Stored as "scrypt$<logN>$<r>$<p>$<salt>$<hash>" (base64), so the settings can be raised later and
   old hashes still verify. Unicode is normalised (NFKC) before hashing, so the same password typed on another
   keyboard still matches. */

const LOG_N = 15;
const R = 8;
const P = 3;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const PREFIX = 'scrypt';

const derive = (password: string, salt: Buffer, logN: number, r: number, p: number, keyBytes: number) =>
  new Promise<Buffer>((resolve, reject) => {
    // scrypt needs 128 · N · r bytes; allow twice that.
    const options: ScryptOptions = { N: 2 ** logN, r, p, maxmem: 256 * 2 ** logN * r };
    scrypt(password.normalize('NFKC'), salt, keyBytes, options, (err, key) => (err ? reject(err) : resolve(key)));
  });

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, LOG_N, R, P, KEY_BYTES);
  return [PREFIX, LOG_N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

/** Constant-time check. A stored value that is not a hash this code made (or asks for absurd settings) never matches. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== PREFIX) return false;
  const [logN, r, p] = parts.slice(1, 4).map(Number);
  if (![logN, r, p].every(Number.isInteger) || logN < 14 || logN > 20 || r < 1 || r > 16 || p < 1 || p > 16)
    return false;
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (salt.length < 16 || expected.length < 16 || expected.length > 64) return false;
  const actual = await derive(password, salt, logN, r, p, expected.length);
  return timingSafeEqual(actual, expected);
}

let dummy: Promise<string> | null = null;

/** A real hash of a random password: checked when there is no account (or it is locked), so the answer takes as long
    as a wrong password and the timing does not reveal which emails have an account. */
export function dummyHash(): Promise<string> {
  dummy ??= hashPassword(randomBytes(24).toString('base64'));
  return dummy;
}
