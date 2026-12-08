/* Onboarding documents (O3; spec onboarding-offboarding.md §3 Documents, decided 2026-12-08): the files a case
   collects, one per slot, from the work location's list (frontend app/onboarding/page.tsx `docList`, `REQUIRED_DOCS`
   in lib/profiles.ts, the two-sided Passport and Aadhaar, the photos and the UAE sales-team documents).

   D10 (2026-12-08): required documents are a warning only — submit and approval are never refused for a missing
   one; the wizard and the approver see "n of m required uploaded" and which are missing. A document counts as
   uploaded when every one of its slots has a file (both sides of a two-sided one). Pure. */

import type { Template } from './onboarding-draft.js';

/** The permission a slot needs on top of Onboarding: View to download, Edit to upload or remove. */
export type SlotNeeds = 'identityBank' | 'salary' | null;

export interface DocumentSlot {
  /** Stable key, used in the URL and stored (`onboarding_documents.slot`). */
  slot: string;
  /** The document's name in the location's list — also the key of the draft's `documents.expiries` / `details`. */
  document: string;
  /** What the wizard shows on the upload box. */
  label: string;
  required: boolean;
  needs: SlotNeeds;
  /** Photos: PNG or JPG only. */
  imageOnly: boolean;
}

type Row = [slot: string, document: string, label: string | null, required: boolean, needs?: SlotNeeds, image?: true];

const build = (rows: Row[]): readonly DocumentSlot[] =>
  Object.freeze(
    rows.map(([slot, document, label, required, needs = null, image]) =>
      Object.freeze({ slot, document, label: label ?? document, required, needs, imageOnly: !!image }),
    ),
  );

/** Identity documents need Identity & bank; documents that state pay (offer letter, contract, incentive) need Salary. */
const UAE = build([
  ['passport-front', 'Passport Copy', 'Passport Copy: Front page', true, 'identityBank'],
  ['passport-back', 'Passport Copy', 'Passport Copy: Back page', true, 'identityBank'],
  ['offer-letter', 'Signed Company Offer Letter', null, true, 'salary'],
  ['education-certificate', 'Attested Educational Certificate', null, true],
  ['labour-card', 'Labour Card', null, true, 'identityBank'],
  ['residence-visa', 'Residence Visa', null, true, 'identityBank'],
  ['emirates-id', 'Emirates ID', null, true, 'identityBank'],
  ['nda', 'Signed NDA', null, true],
  ['driving-licence', 'UAE Driving Licence', null, true, 'identityBank'],
  ['medical-insurance', 'Medical Insurance E-Card', null, true],
  ['kpi', 'KPI', null, false],
  ['passport-photo', 'Passport Size Photo', 'Passport size photo', true, null, true],
  ['casual-photo-1', 'Casual Photo', 'Casual photo 1', false, null, true],
  ['casual-photo-2', 'Casual Photo', 'Casual photo 2', false, null, true],
  ['self-approval', 'Self Approval Document Signed', null, false],
  ['target-incentive', 'Target Incentive Agreement', null, false, 'salary'],
]);

const INDIA = build([
  ['passport-front', 'Passport Copy', 'Passport Copy: Front page', false, 'identityBank'],
  ['passport-back', 'Passport Copy', 'Passport Copy: Back page', false, 'identityBank'],
  ['offer-letter', 'Signed Company Offer Letter', null, true, 'salary'],
  ['education-certificate', 'Highest Educational Certificate', null, true],
  ['pan-card', 'PAN Card', null, true, 'identityBank'],
  ['aadhaar-front', 'Aadhaar Card', 'Aadhaar Card: Front side', true, 'identityBank'],
  ['aadhaar-back', 'Aadhaar Card', 'Aadhaar Card: Back side', true, 'identityBank'],
  ['bank-statement', 'Passbook / Bank Statement', null, true, 'identityBank'],
  ['nda', 'Signed NDA', null, true],
  ['employment-contract', 'Signed Employment Contract', null, true, 'salary'],
  ['insurance', 'Insurance Document', null, false],
  ['kpi', 'KPI', null, false],
  ['passport-photo', 'Passport Size Photo', 'Passport size photo', true, null, true],
  ['casual-photo-1', 'Casual Photo', 'Casual photo 1', false, null, true],
  ['casual-photo-2', 'Casual Photo', 'Casual photo 2', false, null, true],
]);

/** The slots of a location's list, in the wizard's order. */
export const slotsFor = (template: Template): readonly DocumentSlot[] => (template === 'INDIA' ? INDIA : UAE);

export const slotOf = (template: Template, slot: string): DocumentSlot | undefined =>
  slotsFor(template).find((s) => s.slot === slot);

export interface RequiredDocuments {
  /** Required documents in the location's list (a two-sided one counts once). */
  total: number;
  uploaded: number;
  /** Required documents not complete, in list order. */
  missing: string[];
}

/** D10: how many required documents are complete — a warning, never a refusal. */
export function requiredDocuments(template: Template, filled: ReadonlySet<string>): RequiredDocuments {
  const byDocument = new Map<string, boolean>();
  for (const s of slotsFor(template).filter((x) => x.required)) {
    byDocument.set(s.document, (byDocument.get(s.document) ?? true) && filled.has(s.slot));
  }
  const missing = [...byDocument].filter(([, done]) => !done).map(([document]) => document);
  return { total: byDocument.size, uploaded: byDocument.size - missing.length, missing };
}

/** A new work location keeps the files its list also has; these slots are not in it and must be removed first. */
export const slotsNotIn = (template: Template, filled: Iterable<string>): string[] =>
  [...filled].filter((slot) => !slotOf(template, slot));

/** Photos are pictures: PNG or JPG. */
export const isImage = (contentType: string) => contentType === 'image/png' || contentType === 'image/jpeg';
