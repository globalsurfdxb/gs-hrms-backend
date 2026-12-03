import { GS_LOGO_SVG } from './letterhead-logo.js';
import {
  BUILT_IN_LETTERS,
  builtInKey,
  DEFAULT_SIGNATORY,
  escapeHtml,
  type LetterContext,
  type LetterCountry,
} from './offer-letter.js';

/* Offer-letter templates and how a letter is laid out (hiring step 6a, spec §3 LetterTemplate / LetterSettings,
   BR-HIR-029…033). Pure. Frontend sources: lib/hiringLetters.ts (LETTER_FIELDS, letterhead, CSS, templateFor,
   sampleLetterValues). Decided 2026-12-03: company → location → built-in (E), signatory per location as text (F), GS
   logo for every letter with footer text and legal entity per location (G), PDF rendered on demand (H). */

/** The merge fields a template may use (frontend LETTER_FIELDS). `html` fields insert a table or list. */
export const LETTER_FIELDS: readonly { key: string; label: string; html?: boolean }[] = [
  { key: 'candidate.fullName', label: 'Candidate full name' },
  { key: 'candidate.firstName', label: 'Candidate first name' },
  { key: 'job.title', label: 'Job title' },
  { key: 'job.department', label: 'Department' },
  { key: 'job.location', label: 'Work location' },
  { key: 'job.employmentType', label: 'Employment type' },
  { key: 'job.responsibilities', label: 'Job responsibilities (bullet list)', html: true },
  { key: 'manager.name', label: 'Reporting manager' },
  { key: 'offer.reference', label: 'Offer reference' },
  { key: 'offer.joiningDate', label: 'Joining date' },
  { key: 'offer.probation', label: 'Probation period' },
  { key: 'offer.expiryDate', label: 'Offer valid until' },
  { key: 'offer.currency', label: 'Currency' },
  { key: 'offer.total', label: 'Total package' },
  { key: 'offer.monthlyCtc', label: 'Monthly cost to company' },
  { key: 'offer.payUnit', label: 'Per month / per year' },
  { key: 'offer.salaryTable', label: 'Salary breakdown (table)', html: true },
  { key: 'company.name', label: 'Company name' },
  { key: 'company.entity', label: 'Legal entity' },
  { key: 'letter.date', label: 'Letter date' },
  { key: 'letter.dateShort', label: 'Letter date (dd/mm/yyyy)' },
  { key: 'recruiter.name', label: 'Recruiter name' },
  { key: 'signatory.name', label: 'Signatory name' },
  { key: 'signatory.title', label: 'Signatory title' },
];

const KNOWN = new Set(LETTER_FIELDS.map((f) => f.key));

/** Every `{{field}}` used in a template, once each, in order. */
export function fieldsUsed(html: string): string[] {
  return [...new Set([...html.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1] as string))];
}

/** BR-HIR-030: fields a template uses that the system cannot fill (a warning on save; they block Send). */
export const unknownFields = (html: string): string[] => fieldsUsed(html).filter((k) => !KNOWN.has(k));

/* ------------------------------------------------------------------ which template is used */

export interface TemplateSlot {
  /** The latest version's id; null when the slot was reset to the built-in letter (or never saved). */
  id: string | null;
  html: string | null;
}

export interface ResolvedTemplate {
  html: string;
  /** Stored on the offer (`letterTemplate`): `TEMPLATE:<version id>` or `BUILT_IN:<country>`. */
  key: string;
  templateId: string | null;
  /** Where it came from, for the screens. */
  source: 'COMPANY' | 'LOCATION' | 'BUILT_IN';
}

/** BR-HIR-029: the company's own template (only when the location keeps letters per company), else the location's,
    else the built-in letter of the location's country. Switching "per company" off ignores company templates but
    deletes nothing. */
export function resolveTemplate(
  country: LetterCountry,
  perCompany: boolean,
  companySlot: TemplateSlot | null,
  locationSlot: TemplateSlot | null,
): ResolvedTemplate {
  if (perCompany && companySlot?.id && companySlot.html) {
    return { html: companySlot.html, key: `TEMPLATE:${companySlot.id}`, templateId: companySlot.id, source: 'COMPANY' };
  }
  if (locationSlot?.id && locationSlot.html) {
    return {
      html: locationSlot.html,
      key: `TEMPLATE:${locationSlot.id}`,
      templateId: locationSlot.id,
      source: 'LOCATION',
    };
  }
  return { html: BUILT_IN_LETTERS[country], key: builtInKey(country), templateId: null, source: 'BUILT_IN' };
}

/* ------------------------------------------------------------------ settings per location */

export interface LetterSettings {
  perCompany: boolean;
  signatory: { name: string; title: string };
  /** The parent company's registered name in this location, e.g. "Global Surf IT LLC". */
  legalEntity: string;
  /** Footer lines (plain text, one per line). Empty = the issuing company's name. */
  footer: string;
}

const PARENT_ENTITY: Record<LetterCountry, string> = { UAE: 'Global Surf IT LLC', INDIA: 'Global Surf IT Pvt Ltd' };

/** Kochi's footer in the frontend (lib/hiringLetters.ts letterhead) — the default until HR sets its own. */
const INDIA_FOOTER =
  'Global Surf IT Private Limited\nTrans Asia Cyberpark, Infopark Phase 2, 10G, Tower 2\nKakkanad, Cochin- 682303\n' +
  'T: 8075490551 · E: hr@globalsurf.ae';

/** Settings when HR has not saved any for the location (the frontend's defaults; Dubai keeps letters per company). */
export function defaultSettings(country: LetterCountry, locationId: string): LetterSettings {
  return {
    perCompany: locationId === 'Dubai',
    signatory: DEFAULT_SIGNATORY[country],
    legalEntity: PARENT_ENTITY[country],
    footer: country === 'INDIA' ? INDIA_FOOTER : '',
  };
}

/* ------------------------------------------------------------------ the printed letter */

const CSS = `body{font-family:Carlito,Calibri,'Segoe UI',Arial,sans-serif;font-size:10.5pt;line-height:1.6;color:#1d2433;margin:0;background:#fff}
.lh-body{padding:0 8%}
h1,h2{font-size:14pt;margin:14px 0 8px}h1.c{text-align:center;font-size:13pt}h3{font-size:10.5pt;margin:16px 0 4px;font-weight:700}
p{margin:0 0 9px;text-align:justify}ul{margin:0 0 10px;padding-left:22px}li{margin:0 0 5px;text-align:justify}
table{border-collapse:collapse;width:100%;margin:6px 0 12px;font-size:10pt}th,td{border:1px solid #c9d0e0;padding:5px 9px;text-align:left}th{background:#f2f5fb}
td.n,th.n{text-align:right}tr.t td{font-weight:700;background:#f7f9fd}
table.ctc th,table.ctc td{border:1px solid #000;padding:4px 7px}table.ctc th{background:#fff}table.ctc td.sec{text-align:center;font-weight:700}
table.ctc td.e{background:#dce6f5}table.ctc td.d{background:#fde4d6}table.ctc td.c{background:#cfe3c2}table.ctc tr.b td{font-weight:700}
.sigblock{margin:22px 0 6px;padding:12px 16px;border:1px solid #c9d0e0;border-radius:8px;break-inside:avoid;font-size:10pt}.sigblock img{display:block;height:70px;width:auto;margin:8px 0 4px}.sigblock small{color:#4b5563}
img{max-width:100%}.pb{break-before:page}.keep,tr{break-inside:avoid}h1,h2,h3{break-after:avoid}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}`;

const LOGO = `data:image/svg+xml;base64,${Buffer.from(GS_LOGO_SVG).toString('base64')}`;

export interface Letterhead {
  /** The name under the logo's alt text and the default footer. */
  entityName: string;
  /** Footer lines, already plain text. */
  footerLines: string[];
}

/** The letterhead of a letter (G): the GS logo, and the location's footer or the issuing company's name. */
export function letterheadFor(settings: LetterSettings, company: { name: string; isParent: boolean }): Letterhead {
  const entityName = company.isParent ? settings.legalEntity : company.name;
  const lines = settings.footer
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return { entityName, footerLines: lines.length ? lines : [entityName] };
}

const head = (h: Letterhead) => `<div class="lh-head"><img src="${LOGO}" alt="${escapeHtml(h.entityName)}"></div>`;
const foot = (h: Letterhead) => `<div class="lh-foot">${h.footerLines.map(escapeHtml).join('<br>')}</div>`;

const page = (title: string, style: string, inner: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${style}</style></head><body>${inner}</body></html>`;

/** The pieces the PDF converter needs: the body pages, plus a header and footer repeated on every page. */
export function letterPdfParts(body: string, h: Letterhead, title: string) {
  // Chromium header/footer templates are separate documents with their own (small) default font size.
  const band = `body{margin:0;width:100%;font-family:Carlito,Calibri,Arial,sans-serif;-webkit-print-color-adjust:exact}`;
  return {
    html: page(title, CSS, `<div class="lh-body">${body}</div>`),
    headerHtml: page(title, `${band}.lh-head{padding:26px 8% 0}.lh-head img{height:46px;display:block}`, head(h)),
    footerHtml: page(
      title,
      `${band}.lh-foot{margin:0 8%;padding:8px 0 18px;border-top:1px solid #d9dde6;font-size:8pt;line-height:1.5;color:#2b3345;width:84%}`,
      foot(h),
    ),
    // Inches. Room for the 46px logo band, and for the footer lines (8pt, 1.5 line height) under the body.
    marginTop: 1.05,
    marginBottom: Math.min(2, 0.45 + h.footerLines.length * 0.17),
  };
}

/** One page to show in a browser (preview): letterhead, body and footer in a single document. */
export function letterPreviewDocument(body: string, h: Letterhead, title: string): string {
  const style =
    `${CSS}.lh-head{padding:26px 8% 10px}.lh-head img{height:46px;display:block}.lh-body{padding:6px 8% 10px}` +
    `.lh-foot{margin:18px 8% 0;padding:10px 0 22px;border-top:1px solid #d9dde6;font-size:8pt;line-height:1.6;color:#2b3345}`;
  return page(title, style, `${head(h)}<div class="lh-body">${body}</div>${foot(h)}`);
}

/* ------------------------------------------------------------------ sample data for the template preview */

/** Fixed sample values (frontend sampleLetterValues) so HR can see a template filled in without a real offer. */
export function sampleContext(
  country: LetterCountry,
  signatory: { name: string; title: string },
  company: { name: string; shortCode: string },
  today: string,
): LetterContext {
  const india = country === 'INDIA';
  return {
    country,
    offer: {
      code: 'OFF-0003',
      joiningDate: '2026-11-11',
      expiryDate: '2026-10-19',
      probationMonths: 6,
      currency: india ? 'INR' : 'AED',
      total: india ? '720000.00' : '13000.00',
      lines: india
        ? [
            { label: 'Basic', amount: '360000.00' },
            { label: 'House Rent Allowance', amount: '144000.00' },
            { label: 'Special Allowance', amount: '120000.00' },
            { label: 'Other Allowance', amount: '96000.00' },
          ]
        : [
            { label: 'Basic', amount: '9000.00' },
            { label: 'Housing', amount: '2500.00' },
            { label: 'Transport', amount: '1500.00' },
          ],
    },
    candidateName: 'Hamza Farouk',
    job: {
      title: 'Network Engineer',
      department: 'Network Engineering',
      employmentType: 'FULL_TIME',
      description:
        'Design, deploy and support client networks.\nOwn incident response for managed customers.\nDocument changes.',
    },
    company,
    managerName: 'Harsha',
    recruiterName: 'Aslima',
    signatory,
    today,
  };
}
