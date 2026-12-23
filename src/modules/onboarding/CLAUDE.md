# Onboarding module

Spec: `docs/modules/onboarding-offboarding.md` (Part A) and `docs/ONBOARDING_PLAN.md` (decisions D1–D14, 2026-12-04).
Frontend sources: `app/onboarding/**`, `lib/onboardingStore.ts`, `lib/access.ts` (`employee:ops:onboarding`).

Built: **O1a**, the case and its drafts (start, save, preview, discard, list, tiles); **O1b**, submit, approve,
send back, resubmit and the offer link (hiring 9b); **O3**, document files (2026-12-08); **O2 B1 + B2**, the joining form
(link, the joiner's page API, filling the case from it, the joining email — 2026-12-22); the joiner's papers
(BR-ONB-025, 2026-12-23).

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
- Submit / resubmit: `domain/submit.rules.ts` `requiredProblems` (D7) plus the employees module's
  `EmployeesOnboardingWriter.problems` (every rule the employee pages apply); both are placed on wizard steps and
  refused together as 400 `onboarding.incomplete`. `application/new-employee.mapper.ts` turns the draft into the
  employee record (secrets revealed only in memory, re-encrypted by the writer).
- One transaction per submit (D8): `OnboardingRepository.submit` opens it; the employee is created through
  `EmployeesOnboardingWriter.create` and the offer linked through `HiringHandoffService.linkHire`.
- Decisions: not by the submitter or last resubmitter, and approval not by anyone who saved the case (BR-ONB-014,
  `assertNotEditor`); the joiner cannot sign in before approval (`core/auth/sign-in-status.ts`); the requested role passes BR-IAM-006 and, for
  Super Admin or HR, needs a Super Admin approver (BR-ONB-013). Approval activates the employee and reduces the
  draft to its settings (`keptAfterApproval`, D13).
- The withdraw listener is registered in `OnboardingService.onModuleInit`; it discards the offer's open draft
  (a submitted case cannot be withdrawn — the offer is linked).
- Documents (O3, `application/onboarding-documents.service.ts`, `api/onboarding-documents.controller.ts`): one
  file per slot of the location's list (`domain/documents.ts`, mirrors the frontend `docList` / `REQUIRED_DOCS`);
  link table `onboarding_documents` → `stored_files` (purpose `ONBOARDING_DOCUMENT`) through core/files'
  `ModuleFilesService` — never `/api/files`, never Prisma on `stored_files` from here. A slot's `needs` adds
  Identity & bank or Salary (View to download, Edit to change). Upload / remove lock the case row
  (`lockOpen`) and do not touch `updatedAt`. Required documents are a warning only (D10). Submit hands the files
  to the employee (`adopt`); a discarded case's files are deleted by the `onboarding.purge-documents` job.
  Uploading or removing a document counts as editing for BR-ONB-014 (`EDITING_ACTIONS`).
- Pre-offer documents (hiring 5a-ii PR 4, BR-ONB-021, `domain/pre-offer.ts`): read through
  `HiringHandoffService.preOfferDocuments` (never hiring tables). Verified files fill obvious slots at start and HR
  uses others (`POST …/documents/:slot/pre-offer`) — a link to hiring's PREOFFER_DOCUMENT file, never a copy. Never
  delete one: removing it from a slot, a discard (`unlinkPreOffer`, in the discard transaction) and the purge only
  unlink it (`removeOwn`). Submit gives every verified pre-offer file to the employee.
- Joining form (O2, `domain/joining-form.ts`, `application/joining-form.service.ts`,
  `infrastructure/joining-forms.repository.ts`, `api/joining-form.controller.ts`, public
  `api/joining-form-link.controller.ts`): one `joining_forms` row per case. The token (`shared/security/link-token.ts`)
  travels in `X-Joining-Token`; only its SHA-256 is stored and the link is returned once; a new link overwrites the
  hash and keeps the answers (BR-ONB-002). Every dead link — replaced, REVOKED, past `lastDay`, case not DRAFT /
  SENT_BACK — is the same 404 `joining_form.invalid` (`linkOpen`). Every joiner write locks the form row and checks
  the token hash and the link again (`stillOpen`). Secrets are sealed like the wizard's (`mergeSecrets`) and never go
  back to the public page, not even masked; a submitted form shows no answers. Audit as "Joiner (joining form)" with
  the IP, section names only. Discard, withdraw and approval close the form in their own transaction
  (`closeJoiningForm`). Making a link needs Identity & bank → View (whoever holds it sees those answers on the page,
  all but the numbers); import (BR-ONB-023) needs Identity & bank → Edit, is guarded by `updatedAt` and counts as
  editing (`EDITING_ACTIONS`). The UAE IBAN rule comes from `EmployeesOnboardingWriter.ibanOk`.
  The joining email (B2, BR-ONB-024): `email: true` on a case from an offer asks hiring for a DRAFT through
  `HiringHandoffService.joiningFormMail` after the link's transaction (never fails it; `mail` null → copy the link);
  the list comes from `joiningReadyList`. Every action that kills a link — a new link without email, stop, discard,
  submit — calls `joiningFormClosed` after its transaction (hiring's withdraw does it itself). Never send it
  ourselves, to another address or with copies: hiring's outbox is the only sender.
  The joiner's papers (BR-ONB-025): `POST/DELETE /public/joining-form/documents/:slot` put files straight into the
  case's slots — only `joinerSlots` (never pay documents), PDF / PNG / JPG (`JOINER_FILE_TYPES`), `JoiningLinkGuard`
  before the multipart body is read. Such a file has no uploader employee (`isJoinerFile`, allowed by the
  `stored_files_uploader_chk` check): the joiner may replace or remove only those; anything else in a slot is
  `RECEIVED` (409 `joining_form.document_received`). The repository locks the case row, then the form row (the order
  a new link and a discard use). Submit also needs the passport size photo and both sides of the passport / Aadhaar
  (`joinerDocumentProblems`, read under the form's row lock).

## Do not

- Discard a case after submit — that goes through Offboarding (D14).
- Put draft answers in audit `before`/`after` or event notes — nor file names (ids, slots and sizes only).
- Serve a document as a storage link, or without the slot's `needs` check.
- Put the joining form token in a URL path, a log or an audit row, or send a joining form secret back to the public
  page.
