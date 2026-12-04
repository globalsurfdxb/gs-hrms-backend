# Onboarding module

Spec: `docs/modules/onboarding-offboarding.md` (Part A) and `docs/ONBOARDING_PLAN.md` (decisions D1–D14, 2026-12-04).
Frontend sources: `app/onboarding/**`, `lib/onboardingStore.ts`, `lib/access.ts` (`employee:ops:onboarding`).

Built so far: **O1a**, the case and its drafts (start, save, preview, discard, list, tiles). **O1b** adds submit,
approval and the offer link (hiring 9b).

## Rules specific to this module

- Permission: Onboarding (`PERMISSIONS.employee.onboarding`), every location (D5). Identity, bank and document
  details also need Identity & bank (View to read masked, Edit to change); salary needs Salary. Starting from an
  offer and the ready-offers list also need Offers → View and full hiring access (Jobs and Requisitions → View).
  Changing the work location needs Edit on whatever sensitive section the move would clear.
- One open case per offer: partial unique index `onboardings_offer_open_key` (BR-ONB-001).
- The draft is one JSON column. Saves are lenient (types and lengths only); formats and required fields are
  checked at submit (O1b) with the employees module's rules.
- Secrets in the draft (passport, Emirates ID, Aadhaar, PAN, account number, UAN, document details) are sealed with
  `FieldCipher` on save and returned masked; a secret left out of a save keeps its value, `""` clears it (BR-ONB-017).
- Every change writes an `OnboardingEvent` (append-only, trigger) and an audit row (`Onboarding`) in one
  transaction — neither holds an answer, only which steps changed.
- Writes are guarded by `updatedAt` (409 `onboarding.changed`).
- Hiring data comes only through `HiringHandoffService` (`hiring.public.ts`).

## Do not

- Discard a case after submit — that goes through Offboarding (D14).
- Put draft answers in audit `before`/`after` or event notes.
