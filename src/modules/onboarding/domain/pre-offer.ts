/* Reusing the pre-offer documents (hiring step 5a-ii PR 4; Q19 and D10 decided 2026-12-10, plan
   PREOFFER_DOCS_PLAN.md step 6). What HR collected and verified before the offer letter fills the onboarding slots, so
   nobody asks the joiner for it twice. The file is never copied: the slot links the same stored file. Pure.

   - Automatic, when the case starts from the offer: a VERIFIED item with exactly one file fills its mapped slot, if
     the location's list has that slot. The mapping is partial on purpose — a wrong automatic fill is worse than HR
     picking. "Residence visa / Emirates ID" is not filled automatically: one upload may be either document.
   - By HR: any verified file into any empty slot that accepts it ("Use for this slot").
   - Removing it from a slot, or discarding the case, only unlinks it; hiring keeps it until its own retention (D10). */

import type { DocumentSlot, SlotNeeds } from './documents.js';

/** Hiring checklist key → onboarding slot. */
export const PRE_OFFER_SLOT: Readonly<Record<string, string>> = {
  passport: 'passport-front',
  education: 'education-certificate',
  pan: 'pan-card',
  aadhaar: 'aadhaar-front',
};

/** What a viewer needs, on top of Onboarding, to see a pre-offer file's details or use it: identity documents need
    Identity & bank, payslips Salary (they state pay) — as the onboarding slots do. */
const NEEDS: Readonly<Record<string, SlotNeeds>> = {
  passport: 'identityBank',
  visa: 'identityBank',
  pan: 'identityBank',
  aadhaar: 'identityBank',
  payslips: 'salary',
};
export const preOfferNeeds = (itemKey: string): SlotNeeds => NEEDS[itemKey] ?? null;

export interface PreOfferItem {
  key: string;
  verified: boolean;
  files: { fileId: string; contentType: string }[];
}

/** Q19: the automatic fills for a new case (no slot is taken yet). */
export function autoFill(
  slots: readonly DocumentSlot[],
  items: readonly PreOfferItem[],
): { slot: string; fileId: string }[] {
  const out: { slot: string; fileId: string }[] = [];
  for (const i of items) {
    const slot = slots.find((s) => s.slot === PRE_OFFER_SLOT[i.key]);
    const [file, ...more] = i.files;
    if (!slot || !i.verified || !file || more.length) continue;
    if (slot.imageOnly && !isPicture(file.contentType)) continue;
    out.push({ slot: slot.slot, fileId: file.fileId });
  }
  return out;
}

const isPicture = (contentType: string) => contentType === 'image/png' || contentType === 'image/jpeg';

/** Every verified file — given to the new employee on submit (with the case's own files). */
export const verifiedFileIds = (items: readonly PreOfferItem[]): string[] =>
  items.filter((i) => i.verified).flatMap((i) => i.files.map((f) => f.fileId));

/** A slot's `needs` decides who may download it, so a pre-offer file only goes where the same permission guards it:
    a passport never into a slot anyone with Onboarding → View may open, payslips only into a Salary slot. */
export const slotGuards = (itemNeeds: SlotNeeds, slotNeeds: SlotNeeds): boolean =>
  itemNeeds === null || itemNeeds === slotNeeds;
