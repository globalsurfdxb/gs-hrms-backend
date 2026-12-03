import { indiaBreakup } from './india-breakup.js';

/* The built-in offer letters and how they are filled in (frontend lib/hiringLetters.ts DEFAULT_LETTER_HTML,
   INDIA_LETTER_HTML, valuesFromContext, renderLetter). Pure. The server renders the letter (spec §9: letter HTML is
   never accepted from the client); every merge value is HTML-escaped. Decided 2026-12-03 (D2): step 5 prepares the
   letter from these built-in templates; uploaded templates per location / company, signatories and the PDF are step 6.
   The stored letter is the body only — the letterhead and footer are added when it is shown or printed. */

export type LetterCountry = 'UAE' | 'INDIA';

/** Everywhere except India. */
const UAE_LETTER = `<p style="text-align:right">{{letter.date}}</p>
<p><strong>{{company.entity}}</strong><br>Strictly private and confidential</p>
<p>Dear {{candidate.firstName}},</p>
<h2>Offer of employment: {{job.title}}</h2>
<p>Reference: {{offer.reference}}</p>
<p>We are delighted to offer you the position of <strong>{{job.title}}</strong> in the <strong>{{job.department}}</strong> department at {{company.name}}, based in {{job.location}}. You will report to {{manager.name}}. This is a {{job.employmentType}} role.</p>
<h3>Start date and probation</h3>
<p>Your employment will begin on <strong>{{offer.joiningDate}}</strong>, subject to the completion of the pre-joining formalities. The first {{offer.probation}} of your employment will be a probation period.</p>
<h3>Compensation</h3>
<p>Your package is <strong>{{offer.currency}} {{offer.total}} {{offer.payUnit}}</strong>, made up as follows:</p>
{{offer.salaryTable}}
<h3>Terms</h3>
<p>This offer is subject to satisfactory references, verification of your documents and the applicable labour law. Your full terms of employment will be set out in your employment contract.</p>
<p>This offer is valid until <strong>{{offer.expiryDate}}</strong>. To accept it, please open the link in the email we sent you, read this letter and respond there.</p>
<p>We look forward to welcoming you to the team.</p>
<p>Yours sincerely,</p>
<p><br><strong>{{signatory.name}}</strong><br>{{signatory.title}}<br>{{company.entity}}</p>`;

/** The Kochi (India) letter of employment, from the "Offer Letter Template" PDF supplied by HR. */
const INDIA_LETTER = `<p>Date: {{letter.dateShort}}</p>
<h1 class="c">LETTER OF EMPLOYMENT</h1>
<p><strong>{{candidate.fullName}}</strong></p>
<p>We are delighted to welcome you to Global Surf IT Private Limited, a leading IT company renowned for delivering exceptional IT and digital experiences in Dubai, supported by our dedicated team in Cochin, India.</p>
<p>We are confident that, in the role of {{job.title}}, you will make a valuable contribution to our {{job.department}} team and to the experience we deliver to our customers.</p>
<p>Please find enclosed your formal employment letter along with all relevant details for your reference.</p>
<h3>COMMENCEMENT OF EMPLOYMENT</h3>
<p>Your employment is effective from <strong>{{offer.joiningDate}}</strong>.</p>
<h3>JOB TITLE</h3>
<p>Your title will be <strong>{{job.title}}</strong>, and you will report to {{manager.name}}.</p>
<h3>JOB ROLES &amp; RESPONSIBILITIES</h3>
{{job.responsibilities}}
<h3 class="pb">REMUNERATION</h3>
<p>Your Monthly CTC will be <strong>{{offer.monthlyCtc}}</strong>. Please refer to the salary breakup provided below.</p>
{{offer.salaryTable}}
<h3>POINTS TO NOTE IN SALARY BREAKUP</h3>
<ul>
<li>Under the new tax regime for FY 2026-27, no tax deduction at source (TDS) is required on your current salary.</li>
<li>Professional Tax will be deducted in accordance with the norms prescribed by the Government of Kerala.</li>
<li>Gratuity is a statutory benefit payable by the company in accordance with the Payment of Gratuity Act, 1972. This amount is included in the CTC for disclosure purposes and will be settled at the time of relieving, subject to fulfilment of the eligibility requirements under the Act during the tenure of employment.</li>
<li>The given salary structure is subject to revision from time to time based on statutory deductions governed by prevailing laws and Government notifications, as well as any employee benefits or entitlements introduced, amended, or withdrawn by the Company in accordance with prevailing Company policies and applicable eligibility criteria.</li>
</ul>
<h3>LEAVE POLICY</h3>
<p><strong>Earned Leave</strong><br>You are entitled to Earned Leave after probation. You are eligible for one earned leave per month only after completion of 22 working days. Three days advance intimation is required to be given for availing Earned Leave.</p>
<p><strong>Public Holiday</strong><br>You will be governed by the Cochin (Kerala) office public holiday calendar. However, as your role is operationally aligned with the Dubai office as well, the following shall apply:</p>
<ul>
<li>Public holidays observed by the Cochin office will be treated as normal holidays.</li>
<li>If you are required to work on a Cochin office public holiday due to Dubai office requirements, you will be eligible for a Compensatory Leave (Comp Off).</li>
<li>However, you will not be assigned to work on public holidays under the Cochin office calendar that are relevant to your culture and beliefs.</li>
<li>Dubai office public holidays shall be treated as normal working days in line with the Cochin office calendar.</li>
<li>If a Dubai office public holiday is availed with prior approval, it will be adjusted against a future Cochin office public holiday or any existing leave balances.</li>
</ul>
<p><strong>Sick Leave</strong><br>You are entitled to sick leave of 10 days per year. In the event of more than one sick leave, you will be required to furnish a doctor’s sick leave certificate for the period of leave.</p>
<p><strong>Unauthorized Absence</strong><br>Unauthorized absence or absence without permission from duty for a continuous period of 7 days would make you lose your lien on employment. In such case your employment shall automatically come to an end without any notice of termination or notice pay.</p>
<h3>WORKING HOURS</h3>
<p><strong>Remote Work Mode:</strong> Working days will be from Monday to Friday, with working hours from 10:00AM to 7:30PM, inclusive of a total break time of 1.5 hours.</p>
<p><strong>Onsite (Office) Mode:</strong> Working days will be from Monday to Friday. You are required to complete 8 working hours per day, exclusive of break hours. Your working hours will be aligned with the UAE office peak time from 8:30 AM GST to 5:30 PM GST.</p>
<p>Irrespective of the flexibility in working hours, you are required to be available during peak working hours, as per team requirements.</p>
<h3>PROTECTIVE COVENANTS</h3>
<p>As part of your employment with the Company, you agree to the following conditions:</p>
<p><strong>CONFIDENTIALITY</strong><br>You acknowledge that during your employment, you may have access to confidential and proprietary information relating to the Company, its clients, partners, financial data, systems, processes, and business operations. You agree to maintain strict confidentiality of such information and shall not disclose, copy, or use it for any purpose other than the performance of your duties. This obligation shall continue during employment and for a period of two (2) years after separation, except for trade secrets, which shall remain protected as per applicable law.</p>
<p><strong>NON-SOLICITATION</strong><br>For a period of one (1) year following separation from employment, you shall not solicit Company employees or clients for personal or third-party benefit.</p>
<p>Detailed terms governing the above obligations shall be set out in the Employment Agreement and Company policies, which you will be required to sign upon joining.</p>
<h3>TRANSFER</h3>
<p>You could be transferred to any of other office/branch/subsidiary/affiliates either domestic or abroad, should the need arise, based on the willingness of both the parties. You will abide by company’s rules and regulations as may be in effect from time to time with respect to your function, grade or location where you work in.</p>
<h3>INTELLECTUAL PROPERTY</h3>
<p>Any work product, inventions, improvements, methods, processes, or materials developed by you during the course of your employment and in connection with the Company’s business shall be the sole property of the Company.</p>
<h3>CODE OF CONDUCT</h3>
<p>Global Surf IT Private Limited has a Code of Conduct, primarily to address workplace behavior, ethics, professional standards, confidentiality and protection of company information, non-compete clauses and conflict of interest, ethical handling of clients, colleagues, and company property. You will be requested to sign your acceptance and adhere to these norms once you join the company.</p>
<h3>STANDING ORDERS</h3>
<p>The Company has established operational rules, policies, and procedures that are applicable to all employees. By joining the Company, you agree to comply fully with these Standing Orders, as well as with any rules, regulations, and services currently in force or which may be issued, amended, or introduced from time to time by the Company. Non-compliance with these Standing Orders may result in disciplinary action as per the Company’s policies.</p>
<h3>PROBATIONARY PERIOD</h3>
<p>Your employment is subject to a probationary period for {{offer.probation}} from Date of Joining. After successful completion of the probation period, your performance will be reviewed, and your probation may be either extended, or your employment will be confirmed.</p>
<h3>GOVERNING LAW/JURISDICTION</h3>
<p>Your employment with the Company is subject to Indian laws. All disputes shall be subject to the jurisdiction of High Court of Kerala at Ernakulam, Kerala only.</p>
<h3>NOTICE PERIOD</h3>
<p>During the probation period, the Company may terminate your employment by giving a notice of Seven (7) days or salary in lieu thereof and any termination initiated from the employee will require up to 45 days' notice period during probation period.</p>
<p>In the event that the employee decides to leave the company after successful completion of probation period, the employee will have to serve notice period up to 60 days.</p>
<h3>TERMINATION</h3>
<p>It must be specifically understood that this offer is made based on your proficiency in technical/ professional skills you have declared to possess as per your application for employment and your ability to handle any assignments/jobs independently.</p>
<p>In case the employee's performance falls short of the minimum standard set by the company after completion of probation period, the company shall have the right to terminate your employment by giving a notice of 30 days or salary in lieu thereof.</p>
<h3>DOCUMENT REQUIREMENTS FOR JOINING</h3>
<p>You are required to submit the following documents on the date of your joining:</p>
<ul>
<li>Education certificate [10th Standard &amp; Degree/equivalent]</li>
<li>Experience / Service certificate from all previous employers</li>
<li>Pay slips for the last three months from your previous employment.</li>
<li>Passport size photograph</li>
<li>Copy of PAN Card &amp; Aadhaar Card</li>
<li>Bank account details [Passbook]</li>
<li>Emergency contact numbers.</li>
</ul>
<h3 class="pb">ACKNOWLEDGEMENT</h3>
<p>We are confident that, through your dedication and professionalism, you will achieve significant professional and financial growth with Global Surf IT Private Limited. Your expected joining date is {{offer.joiningDate}}. Please confirm your acceptance by {{offer.expiryDate}}. Please note that this offer will be considered void if not accepted within the specified time frame.</p>
<p>Yours sincerely<br>For Global Surf IT Private Limited</p>
<p><br><br>Company Seal and Sign<br><strong>{{signatory.name}}</strong><br>{{signatory.title}}</p>
<h3>ACCEPTANCE OF EMPLOYMENT LETTER</h3>
<p>I, {{candidate.fullName}}, agree to accept the employment on the terms and conditions mentioned in this appointment letter and the annexure.</p>
<p>I hope to join Global Surf IT Private Limited on {{offer.joiningDate}}.</p>`;

export const BUILT_IN_LETTERS: Record<LetterCountry, string> = { UAE: UAE_LETTER, INDIA: INDIA_LETTER };

/** Template key stored on the offer (`letterTemplate`). */
export const builtInKey = (country: LetterCountry) => `BUILT_IN:${country}`;

/** Who signs, per country, until signatories can be set per location (step 6; frontend SIGNATORY_DEFAULTS). */
export const DEFAULT_SIGNATORY: Record<LetterCountry, { name: string; title: string }> = {
  UAE: { name: 'Muneer', title: 'General Manager' },
  INDIA: { name: 'Shilpa Viswanath', title: 'HR Coordinator' },
};

/** The registered legal entity of the parent company per country (frontend LEGAL_ENTITIES). */
const PARENT_ENTITY: Record<LetterCountry, string> = { UAE: 'Global Surf IT LLC', INDIA: 'Global Surf IT Pvt Ltd' };
/** The parent company's short code: its letters name the legal entity; other companies print their own name. */
export const PARENT_SHORT_CODE = 'GSIT';

export interface LetterContext {
  country: LetterCountry;
  offer: {
    code: string;
    joiningDate: string;
    expiryDate: string;
    probationMonths: number;
    currency: string;
    /** Decimal strings. */
    total: string;
    lines: readonly { label: string; amount: string }[];
  };
  candidateName: string;
  job: { title: string; department: string; employmentType: string; description: string };
  company: { name: string; shortCode: string };
  managerName: string;
  recruiterName: string;
  signatory: { name: string; title: string };
  /** The parent company's registered name in the location (letter settings, step 6a); default per country. */
  legalEntity?: string;
  /** Today in the location's timezone, YYYY-MM-DD. */
  today: string;
}

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}

const EMPLOYMENT: Record<string, string> = { FULL_TIME: 'Full-time', CONTRACT: 'Contract', INTERN: 'Intern' };
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const longDate = (iso: string) =>
  day(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDate = (iso: string) =>
  day(iso).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const money = (amount: string) => Number(amount).toLocaleString('en-US', { maximumFractionDigits: 2 });
const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The India breakup as the letter's salary table (frontend indiaBreakup). */
function indiaTable(c: LetterContext): { html: string; monthlyCtc: number } {
  const b = indiaBreakup(c.offer.lines.map((l) => ({ label: l.label, amount: Number(l.amount) })));
  const e = escapeHtml;
  const row = (label: string, m: number | string, bold = false) =>
    `<tr${bold ? ' class="b"' : ''}><td>${label}</td><td class="n">${typeof m === 'number' ? inr(m) : m}</td><td class="n">${typeof m === 'number' ? inr(m * 12) : m}</td></tr>`;
  const html = `<table class="ctc keep"><tbody>
<tr><td style="width:40%">Name</td><td colspan="2">${e(c.candidateName)}</td></tr>
<tr><td>Designation</td><td colspan="2">${e(c.job.title)}</td></tr>
<tr class="b"><td>Components</td><td class="n">Monthly (INR)</td><td class="n">Annual (INR)</td></tr>
<tr><td colspan="3" class="sec e">EARNINGS / GROSS SALARY</td></tr>
${row('Basic', b.basic)}${row('HRA', b.hra)}${row('Other Allowance', b.other)}${row('Gross Salary', b.gross, true)}
<tr><td colspan="3" class="sec d">EMPLOYEE STATUTORY DEDUCTIONS</td></tr>
${row('Employee Provident Fund (EPF)', b.epf)}${row('Professional Tax', b.professionalTax)}${row('Income Tax / TDS', 'Nil')}${row('Indicative Take-Home Salary (before PT/TDS and other applicable deductions)', b.takeHome, true)}
<tr><td colspan="3" class="sec c">CTC COMPONENTS</td></tr>
${row('Gross Salary', b.gross)}${row('Employer PF Contribution', b.employerPf)}${row('CTC excluding Gratuity', b.ctcExGratuity, true)}${row('Gratuity', b.gratuity)}${row('TOTAL COST TO COMPANY (CTC)', b.ctc, true)}
</tbody></table>`;
  return { html, monthlyCtc: b.ctc };
}

/** Values (already safe to put in HTML) for each letter field (frontend valuesFromContext). */
export function letterValues(c: LetterContext): Record<string, string> {
  const e = escapeHtml;
  const o = c.offer;
  const india = c.country === 'INDIA';
  const unit = india ? 'per year' : 'per month';
  const rows = o.lines
    .filter((l) => Number(l.amount) > 0)
    .map((l) => `<tr><td>${e(l.label)}</td><td class="n">${e(o.currency)} ${money(l.amount)}</td></tr>`)
    .join('');
  const breakup = india ? indiaTable(c) : null;
  const bullets = c.job.description
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const parent = c.company.shortCode === PARENT_SHORT_CODE;
  return {
    'candidate.fullName': e(c.candidateName),
    'candidate.firstName': e(c.candidateName.trim().split(/\s+/)[0] ?? ''),
    'job.title': e(c.job.title),
    'job.department': e(c.job.department),
    'job.location': e(india ? 'Kochi, India' : 'Dubai, United Arab Emirates'),
    'job.employmentType': e(EMPLOYMENT[c.job.employmentType] ?? c.job.employmentType),
    'job.responsibilities': bullets.length
      ? `<ul>${bullets.map((b) => `<li>${e(b)}</li>`).join('')}</ul>`
      : '<p>Your detailed responsibilities will be shared by your reporting manager.</p>',
    'manager.name': e(c.managerName),
    'company.entity': e(parent ? (c.legalEntity ?? PARENT_ENTITY[c.country]) : c.company.name),
    'company.name': e(c.company.name),
    'offer.reference': e(o.code),
    'offer.joiningDate': e(longDate(o.joiningDate)),
    'offer.probation': e(
      o.probationMonths ? `${o.probationMonths} month${o.probationMonths === 1 ? '' : 's'}` : 'no probation',
    ),
    'offer.expiryDate': e(longDate(o.expiryDate)),
    'offer.currency': e(o.currency),
    'offer.total': e(money(o.total)),
    'offer.payUnit': e(unit),
    'offer.salaryTable': breakup
      ? breakup.html
      : `<table><thead><tr><th>Component</th><th class="n">Amount (${e(unit)})</th></tr></thead><tbody>${rows}<tr class="t"><td>Total</td><td class="n">${e(o.currency)} ${money(o.total)}</td></tr></tbody></table>`,
    'offer.monthlyCtc': e(breakup ? `${o.currency} ${inr(breakup.monthlyCtc)}` : `${o.currency} ${money(o.total)}`),
    'letter.date': e(longDate(c.today)),
    'letter.dateShort': e(shortDate(c.today)),
    'recruiter.name': e(c.recruiterName),
    'signatory.name': e(c.signatory.name),
    'signatory.title': e(c.signatory.title),
  };
}

/** Fills the fields it has values for; the rest stay as {{field}} (frontend renderLetter). */
export function renderLetter(html: string, values: Record<string, string>): string {
  return html
    .replace(/<p>\s*(\{\{\s*offer\.salaryTable\s*\}\}|\{\{\s*job\.responsibilities\s*\}\})\s*<\/p>/g, '$1')
    .replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, key: string) => (values[key] ? values[key] : `{{${key}}}`));
}

/** BR-HIR-017 (built-in part): the country's letter filled in for this offer. */
export const builtInLetter = (c: LetterContext): string => renderLetter(BUILT_IN_LETTERS[c.country], letterValues(c));
