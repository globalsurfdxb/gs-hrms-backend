import { createHash, randomBytes } from 'node:crypto';

/* Candidate link tokens — the offer link (step 6b, security.md §5) and the documents link (step 5a-ii): 256 random
   bits, base64url (43 characters). Only the SHA-256 hash is stored; the token is shown to HR once, when the offer is
   sent or the documents are requested. Same scheme as session tokens. */

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const newLinkToken = (): string => randomBytes(32).toString('base64url');

export const hashLinkToken = (token: string): string => createHash('sha256').update(token).digest('base64url');

/** A value that can be a token at all — anything else is "not a valid link" without a database lookup. */
export const looksLikeLinkToken = (value: unknown): value is string => typeof value === 'string' && TOKEN.test(value);

/** The page the candidate opens (frontend route app/offer/respond/[token]). */
export const offerLinkUrl = (appOrigin: string, token: string): string =>
  `${new URL(appOrigin).origin}/offer/respond/${token}`;

/** The candidate's pre-offer documents page (step 5a-ii, frontend route app/offer/documents/[token]) — same token
    scheme, its own hash column (doc_requests.link_token_hash). */
export const documentsLinkUrl = (appOrigin: string, token: string): string =>
  `${new URL(appOrigin).origin}/offer/documents/${token}`;

/** The candidate's interview feedback page (Q28 B3, frontend route app/feedback/[token]) — same token scheme, its own
    hash column (candidate_feedback_requests.link_token_hash). */
export const feedbackLinkUrl = (appOrigin: string, token: string): string =>
  `${new URL(appOrigin).origin}/feedback/${token}`;
