/* Candidate email: built-in templates, merge fields, stage rules and rendering (hiring step 8b, spec §3 "Mail",
   BR-HIR-035…042). Pure TypeScript. Frontend lib/hiringMail.ts (DEFAULT_TEMPLATES, DEFAULT_RULES, MERGE_FIELDS,
   renderText) — the text is the frontend's, word for word.

   Bodies are plain text. The server makes the email's HTML from it (`mailHtml`): every character is escaped, so neither
   a template nor a merge value (a candidate's name comes from a form) can add markup; blank lines become paragraphs and
   web addresses links. Private links (offer, documents, joining form, feedback) never sit in the stored text: rendering puts a
   marker such as `[offer link]` there and returns the real address separately, to be kept encrypted until sending (M2). */

export const TEMPLATE_CATEGORIES = [
  'APPLICATION',
  'SCREENING',
  'INTERVIEW',
  'REJECTION',
  'OFFER',
  'DOCUMENTS',
  'ONBOARDING',
  'OTHER',
] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

/** Labels only, as the frontend ("attached when a mail server is connected"): no file is attached yet. */
export const ATTACHMENT_OPTIONS = [
  'CV',
  'Job description',
  'Offer letter (PDF)',
  'Company profile',
  'Pre-joining documents checklist',
] as const;

export interface MailField {
  key: string;
  label: string;
  sample: string;
  /** A private link: masked as this marker in stored text, the address kept encrypted until sending. */
  marker?: string;
  /** Never a missing field: with no value it is left out (D11, `{{feedback.notice}}`). */
  optional?: true;
}

/** D11: the sentence `{{feedback.notice}}` gives when the job asks for feedback after this round. */
export const FEEDBACK_NOTICE = 'After the interview we will send you a short form about your experience.';

export const MAIL_FIELDS: readonly MailField[] = [
  { key: 'candidate.firstName', label: 'Candidate first name', sample: 'Hamza' },
  { key: 'candidate.fullName', label: 'Candidate full name', sample: 'Hamza Farouk' },
  { key: 'job.title', label: 'Job title', sample: 'Network Engineer' },
  { key: 'job.location', label: 'Job location', sample: 'Dubai, UAE' },
  { key: 'job.department', label: 'Department', sample: 'Network Engineering' },
  { key: 'interview.round', label: 'Interview round', sample: 'Technical Interview' },
  { key: 'interview.date', label: 'Interview date', sample: '14 Oct 2026' },
  { key: 'interview.time', label: 'Interview time', sample: '10:00' },
  { key: 'interview.mode', label: 'Interview mode', sample: 'Teams' },
  { key: 'interview.link', label: 'Interview link', sample: 'https://teams.microsoft.com/l/meetup-join/sample' },
  { key: 'offer.joiningDate', label: 'Joining date', sample: '11 Nov 2026' },
  { key: 'offer.expiryDate', label: 'Offer expiry date', sample: '19 Oct 2026' },
  {
    key: 'onboarding.link',
    label: 'Link to the joining form',
    sample: 'https://hrms.example.com/onboarding/form/sample',
    marker: '[joining form link]',
  },
  { key: 'onboarding.dueDate', label: 'Joining form: complete by', sample: '15 Nov 2026' },
  { key: 'onboarding.documents', label: 'Joining form: what to have ready', sample: '- Passport\n- Photo' },
  {
    key: 'offer.link',
    label: 'Link to read and answer the offer',
    sample: 'https://hrms.example.com/offer/respond/sample',
    marker: '[offer link]',
  },
  {
    key: 'docs.link',
    label: 'Link to confirm and upload documents',
    sample: 'https://hrms.example.com/offer/documents/sample',
    marker: '[documents link]',
  },
  { key: 'docs.dueDate', label: 'Documents: send by', sample: '5 Nov 2026' },
  { key: 'docs.linkLastDay', label: 'Documents: the link works until', sample: '14 Nov 2026' },
  { key: 'docs.list', label: 'Documents: the checklist', sample: '- Education certificates\n- Passport' },
  { key: 'docs.issues', label: 'Documents: what to send again', sample: '- PAN card: the copy is blurred' },
  {
    key: 'feedback.link',
    label: 'Link to give feedback on the interview',
    sample: 'https://hrms.example.com/feedback/sample',
    marker: '[feedback link]',
  },
  { key: 'feedback.linkLastDay', label: 'Interview feedback: the link works until', sample: '28 Oct 2026' },
  {
    key: 'feedback.notice',
    label: 'Interview feedback: notice (empty when the job asks none for the round)',
    sample: FEEDBACK_NOTICE,
    optional: true,
  },
  { key: 'recruiter.name', label: 'Recruiter name', sample: 'Aslima' },
  { key: 'company.name', label: 'Company name', sample: 'Global Surf IT' },
  { key: 'portal.link', label: 'Careers page link', sample: 'https://hrms.example.com/careers/JOB-0001' },
];

const FIELD_KEYS = new Set(MAIL_FIELDS.map((f) => f.key));
const MARKERS = MAIL_FIELDS.filter((f) => f.marker).map((f) => f.marker!);

/* ------------------------------------------------------------------------------------------------ built-ins */

export interface TemplateText {
  name: string;
  category: TemplateCategory;
  subject: string;
  body: string;
  /** null = every location. */
  locationId: string | null;
  attachments: string[];
}

const SIGN = '\n\nKind regards,\n{{recruiter.name}}\n{{company.name}} · Talent Acquisition';

const T = (
  name: string,
  category: TemplateCategory,
  subject: string,
  body: string,
  attachments: string[] = [],
): TemplateText => ({ name, category, subject, body, locationId: null, attachments });

/** The built-in templates, by id: the frontend's 15 (DEFAULT_TEMPLATES) and the two candidate feedback emails (Q28
    B4). Their rows are inserted by the migrations. */
export const BUILT_IN_TEMPLATES: Readonly<Record<string, TemplateText>> = {
  'tpl-received': T(
    'Application received',
    'APPLICATION',
    'We received your application for {{job.title}}',
    'Hi {{candidate.firstName}},\n\nThank you for applying for the {{job.title}} role in {{job.location}}. We have received your application and our team will review it. If your profile is a fit we will contact you about the next step.' +
      SIGN,
  ),
  'tpl-shortlisted': T(
    'Shortlisted',
    'SCREENING',
    'You are shortlisted for {{job.title}}',
    'Hi {{candidate.firstName}},\n\nGood news: your profile has been shortlisted for the {{job.title}} role. A member of our team will be in touch shortly to talk through the next steps.' +
      SIGN,
  ),
  'tpl-interview': T(
    'Interview invitation',
    'INTERVIEW',
    'Interview invitation: {{job.title}} ({{interview.round}})',
    'Hi {{candidate.firstName}},\n\nWe would like to invite you to a {{interview.round}} for the {{job.title}} role.\n\nDate: {{interview.date}}\nTime: {{interview.time}}\nFormat: {{interview.mode}}\nLink / location: {{interview.link}}\n\nPlease reply to confirm that the time works for you.' +
      SIGN,
    ['Job description'],
  ),
  'tpl-resched': T(
    'Interview rescheduled',
    'INTERVIEW',
    'Interview rescheduled: {{job.title}}',
    'Hi {{candidate.firstName}},\n\nYour {{interview.round}} for the {{job.title}} role has been moved.\n\nNew date: {{interview.date}}\nNew time: {{interview.time}}\nFormat: {{interview.mode}}\nLink / location: {{interview.link}}\n\nSorry for the change, and please let us know if the new time does not work.' +
      SIGN,
  ),
  'tpl-reminder': T(
    'Interview reminder',
    'INTERVIEW',
    'Reminder: your interview for {{job.title}}',
    'Hi {{candidate.firstName}},\n\nA quick reminder of your {{interview.round}} on {{interview.date}} at {{interview.time}} ({{interview.mode}}).\nLink / location: {{interview.link}}' +
      SIGN,
  ),
  'tpl-assignment': T(
    'Assignment / test',
    'SCREENING',
    'Next step for {{job.title}}: short assessment',
    'Hi {{candidate.firstName}},\n\nAs the next step for the {{job.title}} role, please complete the short assessment attached. Send it back to us within 3 working days.' +
      SIGN,
  ),
  'tpl-reject': T(
    'Rejection (polite)',
    'REJECTION',
    'Your application for {{job.title}}',
    'Hi {{candidate.firstName}},\n\nThank you for the time you spent with us for the {{job.title}} role. After careful consideration we have decided not to move forward with your application at this time.\n\nWe will keep your details on file and will get in touch if a suitable role opens up. We wish you every success.' +
      SIGN,
  ),
  'tpl-discuss': T(
    'Offer discussion',
    'OFFER',
    'Next steps for the {{job.title}} role',
    'Hi {{candidate.firstName}},\n\nWe enjoyed meeting you and would like to move to the offer stage for the {{job.title}} role. We will share the details of the package shortly.' +
      SIGN,
  ),
  'tpl-feedback': T(
    'Interview feedback request',
    'INTERVIEW',
    'How was your interview for {{job.title}}?',
    'Hi {{candidate.firstName}},\n\nThank you for attending the {{interview.round}} for the {{job.title}} role on {{interview.date}}. We would like to hear about your experience: what went well and what we could do better. It takes about two minutes.\n\n{{feedback.link}}\n\nThe link is private to you and works until {{feedback.linkLastDay}}.' +
      SIGN,
  ),
  'tpl-feedback-reminder': T(
    'Interview feedback reminder',
    'INTERVIEW',
    'Reminder: tell us about your interview for {{job.title}}',
    'Hi {{candidate.firstName}},\n\nA few days ago we sent you a short form about your {{interview.round}} for the {{job.title}} role. If you have a couple of minutes, please use the private link in that email. It works until {{feedback.linkLastDay}}.\n\nIf you cannot find the email, reply to this one and we will send you a new link.' +
      SIGN,
  ),
  'tpl-docs-request': T(
    'Documents request',
    'DOCUMENTS',
    '{{job.title}}: please confirm and share your documents',
    'Hi {{candidate.firstName}},\n\nThank you for taking part in our interview process for the {{job.title}} role. To move forward, kindly confirm your willingness to proceed with this opportunity.\n\nAdditionally, please provide copies of the following documents so that we can prepare your offer letter:\n{{docs.list}}\n\nPlease also share your Employee Background Verification referral: the contact person’s name, designation and contact number.\n\nYou can confirm and upload everything in one place with your private link below. Your answers are saved as you go, so you can come back to the same link.\n\n{{docs.link}}\n\nThe link works until {{docs.linkLastDay}}. Please send everything by {{docs.dueDate}}. If you have any trouble, reply to this email.' +
      SIGN,
  ),
  'tpl-docs-fix': T(
    'Documents: please send again',
    'DOCUMENTS',
    'Action needed: documents for {{job.title}}',
    'Hi {{candidate.firstName}},\n\nThank you for sending your documents. We need you to send the following again:\n{{docs.issues}}\n\nPlease use your private link below to replace them. It replaces the link we sent before, and everything else you sent is kept:\n\n{{docs.link}}\n\nThe link works until {{docs.linkLastDay}}.\n\nOnce these are in we will verify them and move on to your offer letter.' +
      SIGN,
  ),
  'tpl-docs-verified': T(
    'Documents verified',
    'DOCUMENTS',
    'Your documents are verified: {{job.title}}',
    'Hi {{candidate.firstName}},\n\nThank you. We have received and verified all your documents for the {{job.title}} role.\n\nWe will now prepare your offer letter and send it to you shortly.' +
      SIGN,
  ),
  'tpl-offer': T(
    'Offer letter',
    'OFFER',
    'Your offer: {{job.title}} at {{company.name}}',
    'Hi {{candidate.firstName}},\n\nWe are delighted to offer you the {{job.title}} role in {{job.department}}. The proposed joining date is {{offer.joiningDate}} and the offer is valid until {{offer.expiryDate}}.\n\nPlease open the link below to read your offer letter and download a copy. Once you have downloaded it you can accept or decline the offer on the same page.\n\n{{offer.link}}\n\nPlease respond before the offer expires.' +
      SIGN,
  ),
  'tpl-offer-rem': T(
    'Offer reminder',
    'OFFER',
    'Reminder: your offer for {{job.title}} expires on {{offer.expiryDate}}',
    'Hi {{candidate.firstName}},\n\nJust a reminder that your offer for the {{job.title}} role is valid until {{offer.expiryDate}}. Please read the letter and give us your decision here:\n\n{{offer.link}}\n\nLet us know if you have any questions.' +
      SIGN,
  ),
  'tpl-joining': T(
    'Joining form',
    'ONBOARDING',
    'Welcome to {{company.name}}: please complete your joining details',
    'Hi {{candidate.firstName}},\n\nWelcome to {{company.name}}! We are looking forward to you joining us as {{job.title}} on {{offer.joiningDate}}.\n\nBefore your first day, please fill in your joining details using the private link below. It takes about 10 minutes, your answers are saved as you type, and you can come back to the same link.\n\n{{onboarding.link}}\n\nPlease have these ready:\n{{onboarding.documents}}\n\nPlease complete it by {{onboarding.dueDate}}. If you have any trouble, reply to this email.\n\nKind regards,\n{{recruiter.name}}\n{{company.name}} · HR',
  ),
  'tpl-welcome': T(
    'Welcome / pre-joining documents',
    'ONBOARDING',
    'Welcome to {{company.name}}',
    'Hi {{candidate.firstName}},\n\nWelcome to {{company.name}}! We are looking forward to you joining us on {{offer.joiningDate}}.\n\nTo get you set up, please send us the documents on the attached checklist before your first day.' +
      SIGN,
    ['Pre-joining documents checklist'],
  ),
};

export const isBuiltInId = (id: string) => Object.hasOwn(BUILT_IN_TEMPLATES, id);

/* ------------------------------------------------------------------------------------------------ rules */

export const RULE_KEYS = [
  'APPLIED',
  'SCREENING',
  'TECHNICAL_INTERVIEW',
  'HR_INTERVIEW',
  'OFFER',
  'OFFER_SENT',
  'HIRED',
  'REJECTED',
  'INTERVIEW_SCHEDULED',
  'INTERVIEW_RESCHEDULED',
  'DOCS_REQUESTED',
  'DOCS_NEEDS_CHANGES',
  'DOCS_VERIFIED',
  'FEEDBACK_REQUESTED',
  'FEEDBACK_REMINDER',
  'APPLICATION_RECEIVED',
] as const;
export type RuleKey = (typeof RULE_KEYS)[number];
export const RULE_MODES = ['ASK', 'AUTO', 'OFF'] as const;
export type RuleMode = (typeof RULE_MODES)[number];

/** Job distribution B2c (D8): the careers page confirmation goes to someone who is not a candidate yet, so there is no
    candidate for HR's draft — off or automatic only. */
export function modeAllowed(key: RuleKey, mode: RuleMode): boolean {
  return !(key === 'APPLICATION_RECEIVED' && mode === 'ASK');
}

/** Label and when it fires (frontend RULE_KEYS and help text). Applied and Hired stay in the list, as the frontend's,
    but nothing sends them (BR-HIR-043): their text says so, so nobody sets them up expecting an email. */
export const RULE_INFO: Readonly<Record<RuleKey, { label: string; when: string }>> = {
  APPLIED: {
    label: 'Applied',
    when:
      'Not sent at present, so this setting has no effect: adding a candidate to a job sends no email. People who apply ' +
      'on the careers page get “Careers page application received” instead',
  },
  SCREENING: { label: 'Screening', when: 'When a candidate is moved to Screening' },
  TECHNICAL_INTERVIEW: { label: 'Technical Interview', when: 'When a candidate is moved to Technical Interview' },
  HR_INTERVIEW: { label: 'HR Interview', when: 'When a candidate is moved to HR Interview' },
  OFFER: { label: 'Offer', when: 'When a candidate is moved to Offer' },
  OFFER_SENT: { label: 'Offer sent', when: 'When an offer is marked as sent' },
  HIRED: {
    label: 'Hired',
    when:
      'Not sent at present, so this setting has no effect: new joiners get the joining form email, which HR sends ' +
      'from the onboarding case',
  },
  REJECTED: { label: 'Rejected', when: 'When a candidate is rejected' },
  INTERVIEW_SCHEDULED: { label: 'Interview scheduled', when: 'When an interview is scheduled' },
  INTERVIEW_RESCHEDULED: { label: 'Interview rescheduled', when: 'When an interview is moved to another time' },
  // Not in the frontend's stage emails (its documents panel opened the email itself); step 5a-ii PR 3.
  DOCS_REQUESTED: {
    label: 'Documents requested',
    when: 'When documents are asked for, asked for again or reopened (with a new private link)',
  },
  DOCS_NEEDS_CHANGES: {
    label: 'Documents sent back',
    when: 'When a documents review is completed with items to send again (with a new private link)',
  },
  DOCS_VERIFIED: { label: 'Documents verified', when: 'When a documents review is completed with everything verified' },
  // Candidate interview feedback (Q28 B4, BR-HIR-064).
  FEEDBACK_REQUESTED: {
    label: 'Interview feedback request',
    when: 'When an interview is completed and its job asks for feedback, or HR sends a new link (with the private link)',
  },
  FEEDBACK_REMINDER: {
    label: 'Interview feedback reminder',
    when: 'Once, 7 days after the link was issued, if the candidate has not answered and the first email was sent',
  },
  // Job distribution B2c (D8, BR-HIR-071).
  APPLICATION_RECEIVED: {
    label: 'Careers page application received',
    when: 'When someone applies on the careers page (Off or Automatic only; at most one a day per address, no link)',
  },
};

const INTERVIEW_KEYS: ReadonlySet<RuleKey> = new Set([
  'TECHNICAL_INTERVIEW',
  'HR_INTERVIEW',
  'INTERVIEW_SCHEDULED',
  'INTERVIEW_RESCHEDULED',
  'FEEDBACK_REQUESTED',
  'FEEDBACK_REMINDER',
]);
const OFFER_KEYS: ReadonlySet<RuleKey> = new Set(['OFFER_SENT', 'HIRED']);
const DOCS_KEYS: ReadonlySet<RuleKey> = new Set(['DOCS_REQUESTED', 'DOCS_NEEDS_CHANGES', 'DOCS_VERIFIED']);
const FEEDBACK_KEYS: ReadonlySet<RuleKey> = new Set(['FEEDBACK_REQUESTED', 'FEEDBACK_REMINDER']);
/** The fields the careers page confirmation can fill (B2c): no interview, offer, documents or private link yet. */
export const RECEIPT_FIELDS: ReadonlySet<string> = new Set([
  'candidate.firstName',
  'candidate.fullName',
  'job.title',
  'job.location',
  'job.department',
  'recruiter.name',
  'company.name',
  'portal.link',
  'feedback.notice',
]);

/** BR-HIR-038: warnings (never refusals) when a rule's template needs values that event does not have — interview
    fields outside interview events, offer fields outside "offer sent" / "hired" (frontend stage-emails page),
    documents fields outside the documents events, the feedback link outside the feedback request (the reminder points
    to the earlier email: only a new link can be sent, and it is shown once), joining form fields in any rule (O2 B2:
    only onboarding's joining form email has them). `{{feedback.notice}}` fits anywhere. */
export function ruleWarnings(key: RuleKey, t: Pick<TemplateText, 'subject' | 'body'> | null): string[] {
  if (!t) return [];
  const used = fieldsIn(`${t.subject}\n${t.body}`);
  const out: string[] = [];
  if (!INTERVIEW_KEYS.has(key) && used.some((f) => f.startsWith('interview.'))) {
    out.push('This template uses interview details, which this event does not have — they would be left empty.');
  }
  if (!OFFER_KEYS.has(key) && used.some((f) => f.startsWith('offer.'))) {
    out.push('This template uses offer details, which this event does not have — they would be left empty.');
  }
  if (!DOCS_KEYS.has(key) && used.some((f) => f.startsWith('docs.'))) {
    out.push('This template uses documents details, which this event does not have — they would be left empty.');
  }
  if (key !== 'FEEDBACK_REQUESTED' && used.includes('feedback.link')) {
    out.push('This template uses the feedback link, which only the feedback request has — it would be left empty.');
  }
  if (key === 'APPLICATION_RECEIVED' && used.some((f) => !RECEIPT_FIELDS.has(f))) {
    out.push(
      'The careers page confirmation fills only the name, job, recruiter, company and careers page link — with any other field it is not sent.',
    );
  }
  // Onboarding O2 B2: only the joining form email (from an onboarding case, never a stage rule) has these. The careers
  // confirmation's own warning (below) already covers every field it cannot fill.
  if (key !== 'APPLICATION_RECEIVED' && used.some((f) => f.startsWith('onboarding.'))) {
    out.push(
      'This template uses joining form details, which only the joining form email sent from onboarding has — they would be left empty.',
    );
  }
  if (!FEEDBACK_KEYS.has(key) && used.includes('feedback.linkLastDay')) {
    out.push(
      'This template uses the feedback link’s last day, which this event does not have — it would be left empty.',
    );
  }
  return out;
}

const STAGE_KEYS: ReadonlySet<string> = new Set(['SCREENING', 'TECHNICAL_INTERVIEW', 'HR_INTERVIEW', 'OFFER']);

/** BR-HIR-043 (step 8c): which stage email a pipeline change sends. Rejected → REJECTED. A move to another stage
    (Screening, Technical Interview, HR Interview, Offer) → that stage's. Nothing for a move back to Applied (fixed
    2026-12-04), withdraw, on hold, reopen or a move that does not change the stage. Adding a candidate sends nothing
    either: nobody applies through the HRMS (decided 2026-12-04). */
export function stageMailKey(
  before: { stage: string; exit: string | null },
  after: { stage: string; exit: string | null },
): RuleKey | null {
  if (after.exit === 'REJECTED') return before.exit === 'REJECTED' ? null : 'REJECTED';
  if (after.exit !== null || after.stage === before.stage) return null;
  return STAGE_KEYS.has(after.stage) ? (after.stage as RuleKey) : null;
}

/* ------------------------------------------------------------------------------------------------ fields */

/** `{{ key }}`. `[\w.]` and `\s` do not overlap, so the match is linear. */
const FIELD = /\{\{\s*([\w.]{1,60})\s*\}\}/g;

/** Every field key a text uses, once each, in order. */
export const fieldsIn = (text: string): string[] => [...new Set([...text.matchAll(FIELD)].map((m) => m[1]!))];

/** BR-HIR-036: fields the system cannot fill (they block a save). */
export const unknownFields = (text: string): string[] => fieldsIn(text).filter((k) => !FIELD_KEYS.has(k));

/** Fields still in a text (after rendering, or after HR's edits): a draft with any cannot be sent (BR-HIR-040). */
export const unfilledFields = (text: string): string[] => fieldsIn(text);

export type MailValues = Partial<Record<string, string>>;

export interface RenderedMail {
  subject: string;
  /** With private links masked, e.g. `[offer link]`. */
  body: string;
  /** Marker → real address, for the private links the body uses. */
  links: Record<string, string>;
  /** Fields that had no value; left in the text as {{field}}. */
  missing: string[];
}

/** BR-HIR-039: fills a template in one pass (a value is never filled again, so `{{…}}` typed into a form stays
    text). Unknown or empty fields stay as `{{key}}` and are listed. The subject is one line. A signature (plain text)
    goes under the body. */
export function renderMail(
  t: Pick<TemplateText, 'subject' | 'body'>,
  values: MailValues,
  signature = '',
): RenderedMail {
  const missing = new Set<string>();
  const links: Record<string, string> = {};
  const fill = (text: string, line: boolean) =>
    text.replace(FIELD, (whole, key: string) => {
      const raw = values[key]?.trim();
      const field = MAIL_FIELDS.find((f) => f.key === key);
      if (!raw) {
        if (field?.optional) return '';
        missing.add(key);
        return whole;
      }
      if (field?.marker) {
        links[field.marker] = raw;
        return field.marker;
      }
      return line ? oneLine(raw) : raw;
    });
  const subject = oneLine(fill(t.subject, true)).slice(0, 300);
  const sig = signature.trim();
  const body = fill(t.body, false) + (sig ? `\n\n${sig}` : '');
  return { subject, body, links, missing: [...missing] };
}

/** The values a preview uses (frontend sampleValues). */
export const sampleValues = (): MailValues => Object.fromEntries(MAIL_FIELDS.map((f) => [f.key, f.sample]));

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, ' ').trim();

/* ------------------------------------------------------------------------------------------------ the email */

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

/** http(s) addresses in already-escaped text. `[^\s<>"]` cannot run past the end of a word, so no backtracking. */
const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"]+/g;
/** Characters that usually end a sentence rather than an address. */
const TRAILING = /[.,;:!?)\]]+$/;

const anchor = (escapedUrl: string) => `<a href="${escapedUrl}">${escapedUrl}</a>`;

function linkify(escaped: string): string {
  return escaped.replace(URL_IN_TEXT, (url) => {
    const tail = TRAILING.exec(url)?.[0] ?? '';
    const core = url.slice(0, url.length - tail.length);
    return anchor(core) + tail;
  });
}

/** Text with the private-link markers swapped back for their addresses (the email's plain-text part). */
export function mailText(body: string, links: Record<string, string>): string {
  let out = body;
  for (const m of MARKERS) if (links[m]) out = out.split(m).join(links[m]);
  return out;
}

/** BR-HIR-041: the email's HTML from plain text. Everything is escaped; blank lines make paragraphs, line breaks
    `<br>`, http(s) addresses links; a private-link marker becomes its link only when its address is given (otherwise
    it stays as text). The address of a private link must be one of ours (checked by the caller). */
export function mailHtml(body: string, links: Record<string, string>): string {
  // Split on the markers first, so a private address is never run through linkify twice.
  const present = MARKERS.filter((m) => links[m] && body.includes(m));
  let segments: (string | { url: string })[] = [body];
  for (const m of present) {
    segments = segments.flatMap((s) =>
      typeof s === 'string' ? s.split(m).flatMap((part, i) => (i === 0 ? [part] : [{ url: links[m]! }, part])) : [s],
    );
  }
  const html = segments
    .map((s) => (typeof s === 'string' ? linkify(escapeHtml(s)) : anchor(escapeHtml(s.url))))
    .join('');
  const paragraphs = html
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 12px">${p.split('\n').join('<br>')}</p>`)
    .join('\n');
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head>' +
    '<body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937">\n' +
    `${paragraphs}\n</body></html>`
  );
}

/* ------------------------------------------------------------------------------------------------ retention */

/** M3 (decided 2026-12-04): the mail log keeps a message for 24 months from when it was made. */
export const RETENTION_MONTHS = 24;

export function retentionCutoff(now: Date): Date {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - RETENTION_MONTHS);
  return d;
}
