import { AppError, conflict } from '../../../shared/errors/app-error.js';
import { escapeHtml } from './offer-letter.js';
import type { OfferStatus } from './offer.rules.js';

/* The candidate's offer link and e-signature (hiring step 6b, BR-HIR-014, 034). Pure. Frontend sources: gs-hrms
   lib/hiringStore.ts (nameProblem, recordOfferEvent, respondToOffer), lib/hiringLetters.ts (withSignature),
   app/offer/respond/[token]/page.tsx. Decided 2026-12-03: the link is shown to HR once and "send again" issues a new
   one; the signature is kept with the offer and the signed PDF is made on demand; the candidate can download the
   signed copy from the link until the joining date. */

/** What the link shows (BR-HIR-014). A DRAFT offer has no link at all (withdrawn → the link is unknown). */
export type LinkState = 'OPEN' | 'EXPIRED' | 'ACCEPTED' | 'DECLINED';

export function linkState(status: OfferStatus, expiryDay: string, today: string): LinkState | null {
  if (status === 'SENT') return expiryDay < today ? 'EXPIRED' : 'OPEN';
  // BR-HIR-050: the link stays known after the nightly expiry, so the candidate reads "expired", not "not found".
  if (status === 'EXPIRED') return 'EXPIRED';
  if (status === 'ACCEPTED' || status === 'DECLINED') return status;
  return null;
}

/** BR-HIR-014: the candidate may answer only an open offer (sent, not expired in the location's timezone) whose letter
    they downloaded. */
export function assertCanAnswerByLink(state: LinkState, downloaded: boolean): void {
  if (state === 'EXPIRED') {
    throw conflict('offer_link.expired', 'This offer has expired. Please contact the HR team for a fresh offer.');
  }
  if (state !== 'OPEN') throw conflict('offer_link.answered', 'This offer has already been answered');
  if (!downloaded) throw conflict('offer_link.download_first', 'Download the letter first, then respond');
}

/** BR-HIR-034: the signed copy stays available from the link until the joining date (location timezone), only for an
    acceptance signed on the link. */
export const signedCopyOpen = (state: LinkState, signed: boolean, joiningDay: string, today: string) =>
  state === 'ACCEPTED' && signed && today <= joiningDay;

/* ------------------------------------------------------------------ the typed name (frontend nameProblem) */

const squash = (n: string) =>
  n
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[.'’-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** BR-HIR-014: what is wrong with the name typed to accept, in words for the candidate; '' when it is fine. Letters
    only, a first and a last name (when the name on file has both), and the name on file — case, accents, dots,
    hyphens and spacing aside. */
export function nameProblem(entered: string, expected: string): string {
  const typed = entered.replace(/\s+/g, ' ').trim();
  if (!typed) return 'Type your full name to accept.';
  if (!/^\p{L}[\p{L}\s.'’-]*$/u.test(typed)) return 'Use letters only in your name (no numbers or symbols).';
  if (expected.trim().split(/\s+/).length > 1 && typed.split(' ').length < 2) {
    return 'Enter your full name: first and last name.';
  }
  if (squash(typed) !== squash(expected)) return `Enter your name exactly as it appears on the offer: ${expected}.`;
  return '';
}

/* ------------------------------------------------------------------ the signature image */

/** How the candidate made the signature (BR-HIR-014, 2026-12-18): drawn on the pad, their typed name in a script
    style, or an uploaded picture of their signature. The page turns each into a PNG in the browser — the uploaded
    file itself never reaches the server — and the PNG is checked the same way whichever it was. Kept as evidence in
    the offer history and the audit. */
export const SIGNATURE_METHODS = ['DRAWN', 'TYPED', 'UPLOADED'] as const;
export type SignatureMethod = (typeof SIGNATURE_METHODS)[number];

const METHOD_WORDS: Record<SignatureMethod, string> = {
  DRAWN: 'drawn signature',
  TYPED: 'typed signature',
  UPLOADED: 'uploaded signature image',
};

/** The offer history line for an acceptance on the link. */
export const signedEvent = (name: string, method: SignatureMethod): string =>
  `Accepted and e-signed by the candidate (${name}, ${METHOD_WORDS[method]})`;

/** Largest signature image kept (the database allows 200 kB). A pad drawing is typically 5–40 kB. */
export const MAX_SIGNATURE_BYTES = 150_000;
const MAX_SIDE = 2000;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;

/** BR-HIR-014: the page's `data:image/png;base64,…` → the PNG bytes, checked by content (PNG signature and header,
    size, dimensions). Anything else is refused — nothing but a real PNG goes into the letter. */
export function signaturePng(dataUrl: string): Buffer {
  const bad = () => new AppError('offer_link.signature_invalid', 'Add your signature again and resubmit');
  const m = DATA_URL.exec(dataUrl);
  if (!m) throw bad();
  const png = Buffer.from(m[1] as string, 'base64');
  if (png.length > MAX_SIGNATURE_BYTES) {
    throw new AppError('offer_link.signature_too_large', 'The signature image is too large', 413);
  }
  // 8-byte signature, then the IHDR chunk: length (4) "IHDR" (4) width (4) height (4).
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_MAGIC) || png.toString('latin1', 12, 16) !== 'IHDR') {
    throw bad();
  }
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) throw bad();
  return png;
}

/* ------------------------------------------------------------------ the signed letter */

const longDate = (day: string) =>
  new Date(`${day}T00:00:00.000Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

/** The letter with the candidate's e-signature block under it (frontend withSignature). `at` is the signing time in
    the location's wall-clock time. */
export function withSignature(letterHtml: string, s: { png: Buffer; name: string; day: string; time: string }): string {
  const when = `${longDate(s.day)}, ${s.time}`;
  return (
    `${letterHtml}<div class="sigblock"><div><b>Accepted and signed electronically</b></div>` +
    `<img src="data:image/png;base64,${s.png.toString('base64')}" alt="Signature of ${escapeHtml(s.name)}">` +
    `<div>${escapeHtml(s.name)}</div><small>${escapeHtml(when)}</small></div>`
  );
}
