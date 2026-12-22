/* Candidate link tokens — the offer link (step 6b, security.md §5), the documents link (step 5a-ii) and the feedback link
   (Q28): the token scheme lives in shared/security/link-token.ts (also used by onboarding's joining form); the pages
   each link opens are built here. */

export { hashLinkToken, looksLikeLinkToken, newLinkToken } from '../../../shared/security/link-token.js';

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
