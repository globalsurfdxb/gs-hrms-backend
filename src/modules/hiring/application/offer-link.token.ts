import { createHash, randomBytes } from 'node:crypto';

/* Offer-link tokens (step 6b, security.md §5): 256 random bits, base64url (43 characters). Only the SHA-256 hash is
   stored; the token is shown to HR once, when the offer is sent. Same scheme as session tokens. */

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const newLinkToken = (): string => randomBytes(32).toString('base64url');

export const hashLinkToken = (token: string): string => createHash('sha256').update(token).digest('base64url');

/** A value that can be a token at all — anything else is "not a valid link" without a database lookup. */
export const looksLikeLinkToken = (value: unknown): value is string => typeof value === 'string' && TOKEN.test(value);

/** The page the candidate opens (frontend route app/offer/respond/[token]). */
export const offerLinkUrl = (appOrigin: string, token: string): string =>
  `${new URL(appOrigin).origin}/offer/respond/${token}`;
