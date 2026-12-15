import { AppError } from '../../../shared/errors/app-error.js';
import type { CandidateSource } from './candidate.rules.js';

/* Applying on the public careers page (job distribution B2a, BR-HIR-068; JOB_DISTRIBUTION_PLAN.md D5–D7, D14). What a
   stranger sends is checked and cleaned here before it is stored; nothing becomes a candidate until HR accepts it
   (B2b). Pure: no Nest, no Prisma. */

/** The privacy notice and consent text the form shows. The form sends the version it showed; a different one is
    refused, so nobody consents to a text that has changed. Change it together with the frontend's text
    (gs-hrms lib/careersPrivacy.ts). 2026-12-15: interim text with the recommended answers, until Legal approves. */
export const CAREERS_CONSENT_VERSION = '2026-12-15';

/** CVs: PDF or DOCX (no .doc — macros), at most 5 MB (D6). */
export const CAREERS_CV_TYPES = ['.pdf', '.docx'] as const;
export const CAREERS_CV_MAX_BYTES = 5 * 1024 * 1024;

/** D7: beyond the per-IP request limits, at most this many applications per email address a day and per IP an
    hour. Over a limit the request is answered exactly like an accepted one and nothing is stored. */
export const APPLICATIONS_PER_EMAIL_PER_DAY = 3;
export const APPLICATIONS_PER_IP_PER_HOUR = 30;
/** D8 (B2c): the confirmation email goes at most once in 24 hours to one address, whatever it applied for. */
export const RECEIPTS_PER_EMAIL_PER_DAY = 1;

/** D14: the apply link's `?src=` names the board; anything else, or nothing, is the careers page. */
const BOARD_SOURCES: Record<string, CandidateSource> = {
  linkedin: 'LINKEDIN',
  naukri: 'NAUKRI',
  bayt: 'BAYT',
  indeed: 'INDEED',
};

export function sourceFromSrc(src: string | undefined): CandidateSource {
  return BOARD_SOURCES[(src ?? '').trim().toLowerCase()] ?? 'CAREERS_PAGE';
}

export interface ApplyInput {
  name: string;
  email: string;
  phone: string;
  currentCity?: string;
  experienceYears: number;
  noticeDays: number;
  message?: string;
  consent: boolean;
  consentVersion: string;
}

export interface CheckedApplication {
  name: string;
  email: string;
  phone: string;
  currentCity: string;
  experienceYears: number;
  noticeDays: number;
  message: string;
}

/** One line: control characters and runs of spaces become one space. */
const oneLine = (v: string | undefined) =>
  (v ?? '')
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Plain text with line breaks: other control characters go, at most two blank lines in a row. */
export const plainText = (v: string | undefined) =>
  (v ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n]/gu, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** BR-HIR-068: consent to the current text, a name, a phone of 7–15 digits; the rest is bounded by the DTO. */
export function checkApplication(i: ApplyInput): CheckedApplication {
  if (i.consent !== true)
    throw new AppError('careers.consent_required', 'Agree to the privacy notice to send your application');
  if (i.consentVersion !== CAREERS_CONSENT_VERSION)
    throw new AppError('careers.consent_outdated', 'The privacy notice has changed. Reload the page and try again');
  const name = oneLine(i.name);
  if (name.length < 2 || name.length > 120) throw new AppError('careers.invalid_name', 'Enter your full name');
  const phone = oneLine(i.phone);
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15 || !/^\+?[\d\s().-]+$/.test(phone))
    throw new AppError('careers.invalid_phone', 'Enter a valid phone number with the country code');
  const message = plainText(i.message);
  if (message.length > 1000) throw new AppError('careers.message_too_long', 'Keep the message to 1,000 characters');
  return {
    name,
    email: i.email.trim().toLowerCase(),
    phone,
    currentCity: oneLine(i.currentCity).slice(0, 120),
    experienceYears: i.experienceYears,
    noticeDays: i.noticeDays,
    message,
  };
}
