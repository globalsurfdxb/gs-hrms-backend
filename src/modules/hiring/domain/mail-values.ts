import { wallClockIn } from '../../../shared/time/wall-clock.js';
import { FEEDBACK_NOTICE, type MailValues } from './mail-templates.js';

/* The values a candidate email is filled with (BR-HIR-039, frontend lib/hiringMail.ts mergeValues). Pure: the caller
   loads the application and passes what it found. Differences from the frontend, fixed 2026-12-04:
   - `{{recruiter.name}}` is the job's recruiter, not whoever pressed the button (J);
   - links are built by the server from APP_ORIGIN, never from the browser;
   - private links (offer, documents, joining form) are only filled when the event that issued them passes them in;
   - the joining form's due date and list come from onboarding, which owns the form (O2 B2). */

export interface MailContextData {
  candidate: { name: string };
  job: {
    title: string;
    department: string;
    city: string;
    country: string;
    company: string;
    recruiter: string | null;
  };
  /** The interview the email is about, or the application's next scheduled one. */
  interview: { round: string; startsAt: Date; timezone: string; mode: string; link: string } | null;
  /** The application's offer, unless withdrawn. */
  offer: { joiningDate: Date; expiryDate: Date; company: string } | null;
  /** The application's pre-offer documents request, if there is one (step 5a-ii PR 3). */
  docs?: MailDocsData | null;
  /** Candidate interview feedback (Q28 B4): whether the job asks after the interview's round (D11), and the current
      link's last day when the email is about a request. */
  feedback?: { asks: boolean; linkLastDay: string | null } | null;
  /** Private links issued by the event (offer link when an offer is sent, …). */
  links?: { offer?: string; docs?: string; onboarding?: string; feedback?: string };
  /** The joining form email (onboarding O2 B2): complete-by day (location calendar) and what to have ready. */
  onboarding?: { dueDate: string; documents: string } | null;
}

export interface MailDocsData {
  dueDate: Date;
  /** L1: the current link's last day (location calendar), or null without a link. */
  linkLastDay: string | null;
  items: { label: string; hint: string; required: boolean; status: string; note: string | null }[];
  referral: { status: string; note: string | null };
}

/** `{{docs.list}}`: the checklist, one "- " line per item (frontend slotList). */
export function docsList(items: MailDocsData['items']): string {
  return items
    .map((s) => {
      const hint = s.hint ? ` (${s.hint.charAt(0).toLowerCase()}${s.hint.slice(1)})` : '';
      return `- ${s.label}${hint}${s.required ? '' : ' [optional]'}`;
    })
    .join('\n');
}

/** `{{docs.issues}}`: what HR sent back, with HR's notes (frontend issuesText). Empty when nothing was sent back. */
export function docsIssues(d: MailDocsData): string {
  const lines = d.items
    .filter((i) => i.status === 'REJECTED')
    .map((i) => `- ${i.label}: ${i.note || 'please send a clearer or correct copy'}`);
  if (d.referral.status === 'REJECTED') {
    lines.push(`- Background verification referral: ${d.referral.note || 'please check the contact details'}`);
  }
  return lines.join('\n');
}

const ROUND: Record<string, string> = {
  SCREENING_CALL: 'Screening call',
  TECHNICAL: 'Technical interview',
  HR: 'HR interview',
  FINAL: 'Final round',
};
const MODE: Record<string, string> = { IN_PERSON: 'In person', TEAMS: 'Microsoft Teams', PHONE: 'Phone' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-10-14" → "14 Oct 2026" (the frontend's en-GB short date). */
export function mailDate(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
}

const dayOfDate = (d: Date) => d.toISOString().slice(0, 10);

export function mailValues(c: MailContextData): MailValues {
  const first = c.candidate.name.trim().split(/\s+/)[0] ?? '';
  const v: MailValues = {
    'candidate.firstName': first,
    'candidate.fullName': c.candidate.name.trim(),
    'job.title': c.job.title,
    'job.department': c.job.department,
    'job.location': `${c.job.city}, ${c.job.country}`,
    'company.name': c.offer?.company ?? c.job.company,
    'recruiter.name': c.job.recruiter ?? undefined,
  };
  if (c.interview) {
    const at = wallClockIn(c.interview.startsAt, c.interview.timezone);
    v['interview.round'] = ROUND[c.interview.round] ?? c.interview.round;
    v['interview.date'] = mailDate(at.day);
    v['interview.time'] = at.time;
    v['interview.mode'] = MODE[c.interview.mode] ?? c.interview.mode;
    v['interview.link'] =
      c.interview.link.trim() ||
      (c.interview.mode === 'IN_PERSON' ? 'Our office (we will share the directions)' : undefined);
  }
  if (c.offer) {
    v['offer.joiningDate'] = mailDate(dayOfDate(c.offer.joiningDate));
    v['offer.expiryDate'] = mailDate(dayOfDate(c.offer.expiryDate));
  }
  if (c.docs) {
    v['docs.dueDate'] = mailDate(dayOfDate(c.docs.dueDate));
    if (c.docs.linkLastDay) v['docs.linkLastDay'] = mailDate(c.docs.linkLastDay);
    v['docs.list'] = docsList(c.docs.items) || undefined;
    v['docs.issues'] = docsIssues(c.docs) || undefined;
  }
  if (c.feedback?.asks) v['feedback.notice'] = FEEDBACK_NOTICE;
  if (c.feedback?.linkLastDay) v['feedback.linkLastDay'] = mailDate(c.feedback.linkLastDay);
  if (c.links?.feedback) v['feedback.link'] = c.links.feedback;
  if (c.links?.offer) v['offer.link'] = c.links.offer;
  if (c.links?.docs) v['docs.link'] = c.links.docs;
  if (c.links?.onboarding) v['onboarding.link'] = c.links.onboarding;
  if (c.onboarding) {
    v['onboarding.dueDate'] = mailDate(c.onboarding.dueDate);
    v['onboarding.documents'] = c.onboarding.documents.trim() || undefined;
  }
  return v;
}

/* ------------------------------------------------------------------------------------- recruiter change (BR-HIR-074) */

/** The email text a recruiter change touches. */
export interface WaitingMailText {
  subject: string;
  body: string;
  missing: string[];
}

const SUBJECT_MAX = 300;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** BR-HIR-074: an email still waiting for HR (a draft, or one that failed) after the job's recruiter changed. The old
    recruiter's full name, as whole words, and any `{{recruiter.name}}` left unfilled become the new name — in one
    pass, so a new name that contains the old one is not replaced twice. Null when nothing changes. Plain text: the
    HTML is made, escaped, when the email is sent. */
export function followRecruiter(m: WaitingMailText, from: string | null, to: string): WaitingMailText | null {
  const field = String.raw`\{\{\s*recruiter\.name\s*\}\}`;
  const name =
    from?.trim() && from.trim() !== to ? String.raw`(?<![\p{L}\p{N}])${escapeRe(from.trim())}(?![\p{L}\p{N}])` : null;
  const pattern = new RegExp(name ? `${field}|${name}` : field, 'gu');
  const swap = (text: string) => text.replace(pattern, () => to);
  const subject = swap(m.subject).slice(0, SUBJECT_MAX);
  const body = swap(m.body);
  if (subject === m.subject && body === m.body) return null;
  return { subject, body, missing: m.missing.filter((k) => k !== 'recruiter.name') };
}
