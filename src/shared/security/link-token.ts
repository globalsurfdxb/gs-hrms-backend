import { createHash, randomBytes } from 'node:crypto';

/* Private link tokens for people without an account — the candidate's offer, documents and feedback links (hiring)
   and the joiner's joining form (onboarding O2): 256 random bits, base64url (43 characters). Only the SHA-256 hash is
   stored; the token is shown once, when the link is made. Same scheme as session tokens (security.md §5). */

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const newLinkToken = (): string => randomBytes(32).toString('base64url');

export const hashLinkToken = (token: string): string => createHash('sha256').update(token).digest('base64url');

/** A value that can be a token at all — anything else is "not a valid link" without a database lookup. */
export const looksLikeLinkToken = (value: unknown): value is string => typeof value === 'string' && TOKEN.test(value);
