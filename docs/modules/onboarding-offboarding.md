# Onboarding & offboarding

- Status: Onboarding — decisions D1–D14 approved 2026-12-04 (`docs/ONBOARDING_PLAN.md` §5); **O1 built** (O1a: case and
  drafts — start, save, salary preview, discard, list, tiles; O1b: submit, approval, send back, resubmit, offer link);
  **O3 documents built** 2026-12-08 (files on Dropbox for now, `docs/files.md`); pre-offer documents reused since
  hiring 5a-ii PR 4 (2026-12-10, BR-ONB-021). Offboarding — planned.
- Phase: 1
- Source modules: `src/modules/onboarding/`, `src/modules/offboarding/`
- Frontend checked at `gs-hrms` commit `485b406` (2026-12-03).

# Part A — Onboarding

## 1. Purpose and scope

Turns an **accepted offer** (or a hand-started hire) into an **employee**: HR fills a 10-step wizard, optionally
with the joiner's own answers from a private **joining form**, submits it (the employee is created with status
`ONBOARDING`), and an approver approves it or sends it back.

Not in onboarding: the offer itself and "candidate backed out" (Hiring, `hiring.md` BR-HIR-013/028 — withdraw
acceptance), the employee profile pages after approval (Employees), payroll set-up, asset requests, document
renewal reminders (Compliance).

## 2. Frontend sources

| File                                                           | What it defines                                                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `app/onboarding/page.tsx`                                      | list + tiles, accepted-offers panel, 10-step wizard (fields, validation), drafts, approval drawer, UAE visa tracker |
| `app/onboarding/form/[token]/page.tsx`                         | public joining form (joiner's own answers, its own validation set)                                                  |
| `components/onboarding/JoiningFormActions.tsx`                 | send / resend / link-only joining form, email dialog, suggested work email                                          |
| `lib/onboardingForms.ts`                                       | joining-form store: `sendInvite`, `markOpened`, `saveFormDraft`, `submitForm`, `markImported`                       |
| `lib/hiringHandoff.ts`                                         | prefill from offer: salary-line and employment-type mapping, prefill problems                                       |
| `lib/employeeStore.ts`                                         | `addEmployee` (submit), `decideOnboarding`, `resubmitOnboarding`, `employeeOfRequest`                               |
| `lib/payroll.ts`                                               | statutory figures (India PF/ESI/PT/gratuity/CTC, UAE ILOE/pension/gratuity)                                         |
| `lib/workflow.ts`, `app/admin/workflow/page.tsx`               | approval chain shown in the drawer (display only)                                                                   |
| `lib/hiringStore.ts` (`completeHire`, `withdrawAcceptedOffer`) | hiring side of the hand-over                                                                                        |
| `lib/access.ts`, `lib/nav.ts`, `lib/guard.ts`                  | `employee:ops:onboarding`, route rules; joining form route is public (`components/shell/AppShell.tsx:28`)           |

The frontend keeps everything in `localStorage`: drafts per HR user **and per browser**, joining forms, new hires,
decisions. Full field-by-field extraction with file:line references: kept with the build plan
(`ONBOARDING_PLAN.md`, appendix).

## 3. Entities

```mermaid
erDiagram
  OFFER |o--o| ONBOARDING : "starts (accepted, not yet linked)"
  ONBOARDING ||--o| EMPLOYEE : "creates on submit"
  ONBOARDING ||--o{ ONBOARDING_EVENT : history
  ONBOARDING ||--o{ ONBOARDING_DOCUMENT : "one file per slot (O3)"
  ONBOARDING_DOCUMENT ||--|| STORED_FILE : "core/files"
  ONBOARDING ||--o| JOINING_FORM : "one per onboarding"
  ONBOARDING ||--o| VISA_TRACKER : "UAE only"
```

**Onboarding** (`onboardings`, code `ONB-0001` from a sequence) — the case, from first save to approval. Replaces the
frontend's per-user draft **and** its `OnboardingRequest` (which had no employee FK, no author, no decision fields).

- `offerId` (nullable, unique — one onboarding per offer; null = hand-started), `employeeId` (null until submit),
  `locationId`, `status`, `step` (1–10, last step reached), `joiningDate`, candidate name for the list.
- `draft` JSONB: the wizard state until submit. Sensitive values (passport, Emirates ID, Aadhaar, PAN, UAN, account
  number) stored only as `FieldCipher` output inside it; salary lines plain (access-protected, as in employees).
- `requestedRoleId` — the system role the joiner will get (applied on approval, BR-ONB-013).
- Settings the frontend collects and drops at submit, kept here: asset flags, document-reminder days/recipients,
  notify-on-upload, PF on full wage (D-list in §10).
- `submittedById/At`, `decidedById/At`, `decisionNote`, `createdById`, `updatedAt` (optimistic guard).

**OnboardingEvent** (append-only by trigger): created, saved (step), submitted, approved, sent back, resubmitted,
discarded, joining-form sent/opened/submitted/imported, visa stage changed — actor, time, note. Feeds the drawer
history; audit rows are written alongside.

**OnboardingDocument** (`onboarding_documents`, step O3) — one file per slot of the location's list: key
`(onboardingId, slot)`, `fileId` (unique) → `stored_files` (purpose `ONBOARDING_DOCUMENT`, owned by core/files:
provider, key, name, type, size, uploader). The slots (`domain/documents.ts`) follow the frontend's `docList`:
both sides of the passport and Aadhaar, the photos (passport size, two casual), the UAE sales-team documents. The
file's owner is the employee from submit on; a discarded case's files are deleted.

**Employee** (owned by Employees) — created at submit with status `ONBOARDING`, role `Employee`, and the profile,
emergency contacts, experience, education, family, identity & bank (encrypted) and salary components the employees
module already stores (`prisma/schema/employees.prisma`). Onboarding writes them through the employees module's
public write service, never its repositories.

**JoiningForm** (`joining_forms`, step O2) — `onboardingId` (unique), token **hash**, `status`
`SENT | OPENED | SUBMITTED | REVOKED`, `toWork`, `toPersonal`, `dueDate`, `expiresAt`, `emailed`, `sentAt/By`,
`openedAt`, `submittedAt`, `importedAt`, `answers` JSONB (sensitive values encrypted).

**VisaTracker** (step O4, UAE) — current stage index 0…20 plus a dated row per completed stage (who, when). Stages
(`app/onboarding/page.tsx:39-55`): _Preparation & Documents_ 0 Visa Request Initiated · 1 Documents Collection &
Verification · 2 MOHRE Job Offer Creation · 3 Employee Signature; _Work Permit_ 4 Submitted to MOHRE · 5 Approved;
_Entry Permit_ 6 Submitted to GDRFA · 7 Issued · 8 Shared with Employee · 9 Employee Enters UAE · 10 ILOE
Completed; _Medical & Insurance_ 11 Medical Fitness Test · 12 Health Insurance Application · 13 Issued; _Emirates ID
& Residence_ 14 EID Application · 15 Biometrics · 16 MOHRE Employment Contract Submitted · 17 Residence Permit
Submitted to GDRFA · 18 Residence Permit Issued · 19 Emirates ID Issued. Outputs ready after: Work Permit (5), Entry
Permit (7), Medical (11), Insurance (13), Residence (18), Emirates ID (19).

### Wizard steps and fields

Personal → Employment → Identity (UAE Passport/Visa/EID · India Passport/Aadhaar/PAN) → Emergency → Experience &
Education → Family → Bank & PF → Salary → Documents → Assets & Approval. The location template (`uae` | `india`)
decides the fields. Key rules (all validated again on the server at submit — BR-ONB-008/010):

- **Personal**: full name (UAE "as per passport"; India built from first/middle/last, first + last required),
  personal mobile (location phone digits), personal email, date of birth (not future; age ≥ 18 — D7), nationality
  (Other → text), gender, marital status, blood group, current / permanent address.
- **Employment**: company operating at the location (active only), department of that company at the location,
  designation of that department, reporting manager (active employee), employment type
  (Permanent/Contract/Probation), system role, work email (unique, lower-cased), joining date, seating, work phone,
  extension. Employee code and probation end are computed (BR-ONB-011/012).
- **Identity**: UAE — passport number (required), Emirates ID `784-NNNN-NNNNNNN-N`, passport / visa / EID / labour
  card expiries, labour card expiry ≥ issue. India — Aadhaar 12 digits + name (required), PAN `AAAAA9999A` + name
  (required), passport optional (6–9 letters/digits; expiry required with it).
- **Emergency**: two groups (UAE local / home country; India primary / alternate), name + relationship + mobile.
- **Experience / education / family**: rows; a started row needs company / institution / name; end ≥ start.
- **Bank & PF**: UAE — WPS or bank transfer, bank, holder, IBAN (AE + 21 digits, mod-97). India — bank transfer or
  cheque, bank, holder, account 9–18 digits typed twice, IFSC `AAAA0XXXXXX`, branch name; PF enrolled Yes/No → UAN
  (12 digits) + UAN mobile required when Yes, PF member id and EPS eligibility optional.
- **Salary** (monthly): India Basic (> 0), HRA, Fixed, Other + typed deductions Advance / Other; UAE Basic Salary
  (> 0), Transportation, Accommodation. Statutory employee deductions computed on the server (BR-ONB-007).
- **Documents**: location checklist (`REQUIRED_DOCS`), two-sided passport / Aadhaar, expiry per expiring document,
  free-text details; one uploaded file per slot (O3, `/onboarding/:id/documents/:slot`). Required documents are a
  warning only (D10): "n of m required uploaded" and the missing ones, never a refusal. Attachments on experience
  and education rows are not built.
- **Assets & approval**: asset flags, review, approval chain.

### Prefill from an accepted offer (`lib/hiringHandoff.ts`)

Name, personal email, phone (country code stripped), location, company, department, designation (title match in the
department), manager = job's hiring manager, joining date, experience years, employment type (Full-time → Permanent,
Contract → Contract, Intern → Probation), salary lines (UAE Basic → Basic Salary, Housing → Accommodation Allowance,
Transport → Transportation Allowance; India yearly ÷ 12 rounded, Basic → Basic, HRA → HRA, Special → Fixed, Other →
Other; anything else listed as "not mapped"), pre-offer documents (label, verified) and the BGV referral. **Built
(hiring 5a-ii PR 4):** the pre-offer documents and the referral are read from hiring at view time (`documents.preOffer`,
through `HiringHandoffService.preOfferDocuments`), not copied into the draft; their files are reused (BR-ONB-021).

### Statutory figures (`lib/payroll.ts`, indicative — payroll confirms)

- **India**: gross = basic + hra + fixed + other; wages = max(basic, 50 % gross); PF wage = min(wages, 15,000) unless
  "PF on full wage"; EPF employee 12 % (rounded); EPS 8.33 % of min(PF wage, 15,000); employer EPF 12 % − EPS; EDLI
  0.5 %; admin 0.5 %; ESI 0.75 % / 3.25 % (ceil) when 0 < gross ≤ 21,000; professional tax = Kerala half-year slab of
  gross × 6 (≥ 125,000 → 1,250; ≥ 100,000 → 1,000; ≥ 45,000 → 750; ≥ 30,000 → 600; ≥ 18,000 → 450; ≥ 12,000 → 320)
  ÷ 6; gratuity = wages × 15 / 26 / 12; monthly CTC = gross + employer contributions + gratuity.
- **UAE**: ILOE AED 5 (basic ≤ 16,000) or 10, paid by the employee, not deducted; pension only for UAE nationals:
  base = min(total, 70,000), employee 11 %, government 2.5 % when base < 20,000, employer 15 % − government share;
  gratuity accrual basic × 21 / 30 / 12 (first five years), basic / 12 after.
- Saved as salary deduction lines: EPF Contribution, ESI Contribution, Professional Tax (India), Pension (employee
  11 %) (UAE nationals), plus typed deductions. Employer figures are returned for display only.

## 4. State machines

```mermaid
stateDiagram-v2
  [*] --> DRAFT: start (from accepted offer, or by hand)
  DRAFT --> DRAFT: save step (autosave)
  DRAFT --> DISCARDED: discard / candidate backed out (Hiring)
  DRAFT --> PENDING_APPROVAL: submit (employee created, status ONBOARDING)
  PENDING_APPROVAL --> APPROVED: approve (not the submitter)
  PENDING_APPROVAL --> SENT_BACK: send back (note)
  SENT_BACK --> PENDING_APPROVAL: resubmit (validated again)
  APPROVED --> [*]: employee ACTIVE (D2), requested role applied
```

The frontend has no `DRAFT` request status: drafts live in a separate per-user store, and its `In Progress` means
both "wizard not finished" (seed `onb-2`) and "sent back" — `onb-2` can never be approved. The backend separates
`DRAFT` and `SENT_BACK`.

Joining form (step O2):

```mermaid
stateDiagram-v2
  [*] --> SENT: HR sends (or creates the link without email)
  SENT --> SENT: send again (same link, same answers)
  SENT --> OPENED: joiner opens the link (first time)
  SENT --> SUBMITTED: joiner submits
  OPENED --> SUBMITTED: joiner submits
  SENT --> REVOKED: expired / onboarding discarded / offer withdrawn
  OPENED --> REVOKED: expired / onboarding discarded / offer withdrawn
  SUBMITTED --> SUBMITTED: HR imports into the wizard (importedAt)
```

Employee status: `ONBOARDING` at submit → `ACTIVE` on approval (D2). The directory shows the status as "Managed by
Onboarding and Offboarding".

## 5. Business rules

| Id         | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Enforced in                                                                                                                                       | Test                                                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| BR-ONB-001 | Only an `ACCEPTED` offer not yet linked to an employee starts an onboarding, and only one onboarding per offer (frontend allowed one draft per HR user → two employees for one offer)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `application/onboarding.service.ts` `start`; partial unique index `onboardings_offer_open_key`                                                    | `onboarding.e2e-spec.ts` start                               |
| BR-ONB-002 | One joining form per onboarding; sending again keeps the link and the saved answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                                                 | —                                                            |
| BR-ONB-003 | The joining-form token is 256-bit, stored hashed, single-purpose; it expires (D9) and is revoked when the onboarding is discarded or the offer withdrawn; a submitted form cannot change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | —                                                                                                                                                 | —                                                            |
| BR-ONB-004 | Joining-form due date between today and the joining date (hand-started: no upper bound)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | —                                                                                                                                                 | —                                                            |
| BR-ONB-005 | Only `PENDING_APPROVAL` can be approved or sent back; send back needs a note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `domain/submit.rules.ts` `assertDecidable`; `SendBackOnboardingDto` (note 1–500)                                                                  | `submit.rules.spec.ts`, `submit.e2e-spec.ts` send back       |
| BR-ONB-006 | Only `SENT_BACK` can be resubmitted; the data is validated again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `assertResubmittable`; `OnboardingService.resubmit` (same checks as submit)                                                                       | `submit.rules.spec.ts`, `submit.e2e-spec.ts` resubmit        |
| BR-ONB-007 | Statutory deductions are computed on the server from the salary lines (§3), never taken from the client; employer figures are display only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `domain/statutory.ts`                                                                                                                             | `statutory.spec.ts`, `onboarding.e2e-spec.ts` salary preview |
| BR-ONB-008 | India: first + last name, Aadhaar + name, PAN + name, branch name, PF enrolled required; UAN + linked mobile when enrolled; account number typed twice and equal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `domain/submit.rules.ts` `requiredProblems`                                                                                                       | `submit.rules.spec.ts`                                       |
| BR-ONB-009 | Candidate backed out (Hiring withdraw acceptance) discards the onboarding and revokes its joining form; after submit the employee is closed through Offboarding instead                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `HiringHandoffService.onAcceptanceWithdrawn` → `OnboardingRepository.discardForOffer` (withdraw transaction); linked offer → withdraw refused     | `submit.e2e-spec.ts` the offer                               |
| BR-ONB-010 | Submit validates every step server-side (§3 field rules, location template), work email unique among employees, company active and operating at the location, department/designation/manager valid                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `requiredProblems` + employees `EmployeesOnboardingWriter.problems` (`domain/new-employee.rules.ts`)                                              | `new-employee.rules.spec.ts`, `submit.e2e-spec.ts` submit    |
| BR-ONB-011 | Employee code `GS-NNN` from a database sequence at submit (frontend: max + 1 in the browser)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | employees `onboarding-writer.repository.ts` `nextCode` (sequence `employee_code_seq`)                                                             | `submit.e2e-spec.ts` submit                                  |
| BR-ONB-012 | Probation end = joining date + 6 months, clamped to the month's last day (31 Aug → 28/29 Feb)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `domain/submit.rules.ts` `probationEnd`                                                                                                           | `submit.rules.spec.ts`                                       |
| BR-ONB-013 | The joiner is created with the `Employee` role; the requested role is applied on approval; Super Admin or HR as requested role needs a Super Admin approver (frontend applied any role at once)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `assertMayGrantRole` + BR-IAM-006 `assertCanAssign`; employees `activate`                                                                         | `submit.rules.spec.ts`, `submit.e2e-spec.ts` requested role  |
| BR-ONB-014 | The approver is not the person who submitted or last resubmitted it, nor anyone who saved the case or added or removed a document (they may send it back); the joiner cannot sign in before approval (security.md §2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `assertNotOwnSubmission`, `assertNotEditor` (`EDITING_ACTIONS` events); `core/auth/sign-in-status.ts`                                             | `submit.rules.spec.ts`, `submit.e2e-spec.ts` approve         |
| BR-ONB-015 | Submit from an offer links the offer to the new employee in the same transaction; an offer already linked → 409, nothing created                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | hiring `handoff.repository.ts` `link` (409 `onboarding.offer_linked`) in the submit transaction                                                   | `submit.e2e-spec.ts` the offer                               |
| BR-ONB-016 | Prefill from an accepted offer (O1a): name, personal email, local mobile digits, company / department / designation / manager, employment type (Full-time → Permanent, Contract → Contract, Intern → Probation), joining date, experience; salary lines mapped to the location's earnings (India yearly ÷ 12), lines that do not map listed as `unmapped`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `domain/prefill.ts`                                                                                                                               | `onboarding-draft.spec.ts`, `onboarding.e2e-spec.ts` start   |
| BR-ONB-017 | Draft secrets (passport, Emirates ID, Aadhaar, PAN, account number, UAN, document details) are sealed with `FieldCipher` on save and returned masked; a secret left out of a save keeps its value, `""` clears it; audit rows and events never hold an answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `domain/onboarding-draft.ts` `mergeSecrets` / `mergeDetails`                                                                                      | `onboarding-draft.spec.ts`, `onboarding.e2e-spec.ts` save    |
| BR-ONB-018 | Documents (O3): one file per slot of the location's list (409 `onboarding.document_exists` — remove it first), PDF / PNG / JPG / DOC / DOCX up to 10 MB with matching type and signature, photos PNG or JPG; identity documents need Identity & bank, pay documents (offer letter, contract, target incentive) Salary — View to download, Edit to change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `domain/documents.ts`; `application/onboarding-documents.service.ts`; `OnboardingRepository.attachDocument` (case row locked)                     | `documents.spec.ts`, `documents.e2e-spec.ts`                 |
| BR-ONB-019 | D10: required documents are a warning only — "n of m required uploaded" (a two-sided document counts when both sides are in) and the missing ones; submit and approval are never refused for them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `domain/documents.ts` `requiredDocuments`                                                                                                         | `documents.spec.ts`                                          |
| BR-ONB-021 | Pre-offer documents (hiring Q19 / D10, 2026-12-10): a case started from an offer fills a slot from a VERIFIED pre-offer item with exactly one file when the mapping is obvious (passport → passport-front, education → education-certificate, PAN → pan-card, Aadhaar → aadhaar-front, if the location has the slot; never the visa / Emirates ID item); HR puts any other verified file into an empty slot (`POST …/documents/:slot/pre-offer`; the item's needs → View, the slot's → Edit; 404 `pre_offer_file.not_found`, 409 `onboarding.pre_offer_used`; only into a slot guarded by the permission the item needs — 400 `onboarding.pre_offer_slot`). The file is linked, never copied (purpose stays PREOFFER_DOCUMENT); removing it from a slot or discarding the case only unlinks it (hiring's 90-day retention then applies); submit gives every verified pre-offer file to the employee | `domain/pre-offer.ts` `autoFill`, `verifiedFileIds`; `OnboardingDocumentsService.usePreOffer`, `removeOwn`; `OnboardingRepository.unlinkPreOffer` | `pre-offer.spec.ts`, `preoffer-reuse.e2e-spec.ts`            |
| BR-ONB-020 | Submit hands the case's files to the new employee in the submit transaction; a sent-back case's new files belong to the employee at once; a discarded case's files and bytes are deleted (job `onboarding.purge-documents`, after the discard and daily); a new work location keeps the files its list also has, any other must be removed first (409)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `OnboardingRepository.submit` (`adopt`); `OnboardingDocumentsService.purgeDiscarded`; `OnboardingService.save` (`slotsNotIn`)                     | `documents.e2e-spec.ts`                                      |

## 6. Access

| Action                                               | Permission / rule                                                                                                                                                   | Data scope                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| List, view an onboarding, tiles                      | `employee:ops:onboarding` → View                                                                                                                                    | all locations (as the frontend), D5          |
| Start, save, discard, submit, resubmit, joining form | `employee:ops:onboarding` → Add / Edit (Delete for discard after other people saved it — D5)                                                                        | shared case: anyone with the permission (D3) |
| Identity & bank fields in the wizard                 | additionally `employee:sensitive:identity-bank` → Edit; without it those fields are refused/masked                                                                  | —                                            |
| Salary step                                          | additionally `employee:sensitive:salary` → Edit; without it omitted                                                                                                 | —                                            |
| Documents: download / upload, remove (O3)            | `employee:ops:onboarding` → View / Edit (open case); identity documents also Identity & bank, pay documents Salary (View / Edit) — BR-ONB-018                       | shared case                                  |
| Approve / send back                                  | `employee:ops:onboarding` → Edit and not the submitter; approve also not anyone who saved it (BR-ONB-014); Super Admin for a privileged requested role (BR-ONB-013) | —                                            |
| Accepted offers waiting                              | `employee:ops:onboarding` → View **and** `hiring:recruiting:offers` → View                                                                                          | —                                            |
| Joining form page                                    | public, token only, rate-limited                                                                                                                                    | that one form                                |

Defaults (frontend `lib/access.ts`): Super Admin and HR all actions; Office Admin all but delete; sensitive features
only HR and Super Admin. The frontend gates approval by role name (`canEditEmployees`) and ignores the sensitive
features in the wizard — the backend decides by permission.

## 7. Endpoints

All under `/api/onboarding`. Status: all twelve O1 routes built 2026-12-04 (O1a: list … discard; O1b: submit … resubmit).
Built differences: ready offers needs Onboarding → **Add** (it feeds "Start"); salary preview needs Onboarding → View
and Salary → **View** (it saves nothing); discard takes `?updatedAt=`. Saves are lenient (types and lengths); formats
and required fields are checked at submit. Submit, approve, send back and resubmit take `{ updatedAt }` and answer
200 with the case; a submit or resubmit with problems answers 400 `onboarding.incomplete` with
`details.problems [{ step, field, message }]`. O1b built differences: the requested role must also pass
BR-IAM-006 (the approver holds every permission it grants); after approval the draft keeps only its settings
(salary `pfFullWage`, document reminders, asset flags — D13), the answers live on the employee; account number is
stored once (the "type it twice" check stays in the page). O3 (2026-12-08): the case's `documents` carries
`slots` (the location's list with each file, `canDownload`, `canChange`) and `required` (D10); uploads do not
change `updatedAt`, so they never conflict with the wizard's saves; an empty or unknown slot is 404
`document.not_found`. Bruno: `bruno/onboarding/`.

| Step  | Method  | Path                                        | Access                                        | Notes                                                                                                     |
| ----- | ------- | ------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| O1    | GET     | `/onboarding`                               | Onboarding → View                             | list (status, location, search), paged; drafts included                                                   |
| O1    | GET     | `/onboarding/summary`                       | Onboarding → View                             | tiles: in progress, awaiting approval, starting in 30 days, average progress                              |
| O1    | GET     | `/onboarding/ready-offers`                  | Onboarding → View + Offers → View             | accepted offers with no onboarding and no employee                                                        |
| O1    | POST    | `/onboarding`                               | Onboarding → Add                              | `{ offerId }` (prefilled) or `{ locationId, name }` (by hand); BR-ONB-001                                 |
| O1    | GET     | `/onboarding/:id`                           | Onboarding → View                             | draft (sensitive masked unless allowed), prefill notes, statutory preview, history                        |
| O1    | PATCH   | `/onboarding/:id`                           | Onboarding → Edit                             | save one or more steps while `DRAFT` / `SENT_BACK`; `updatedAt` guard                                     |
| O1    | POST    | `/onboarding/:id/salary-preview`            | Onboarding → Edit + Salary → Edit             | statutory figures for typed lines (no save)                                                               |
| O1    | DELETE  | `/onboarding/:id`                           | Onboarding → Delete (own draft: Edit)         | discard a `DRAFT`                                                                                         |
| O1    | POST    | `/onboarding/:id/submit`                    | Onboarding → Add                              | validates all; creates employee + profile lists + identity/bank + salary; links offer                     |
| O1    | POST    | `/onboarding/:id/approve`                   | Onboarding → Edit, not submitter              | optional note; employee ACTIVE, role applied (D2, BR-ONB-013)                                             |
| O1    | POST    | `/onboarding/:id/send-back`                 | Onboarding → Edit, not submitter              | note required                                                                                             |
| O1    | POST    | `/onboarding/:id/resubmit`                  | Onboarding → Edit                             | `SENT_BACK` → `PENDING_APPROVAL`, validated again                                                         |
| O2    | POST    | `/onboarding/:id/joining-form`              | Onboarding → Edit                             | create or send again; `emailed: false` = link only (email once `core/mail` exists)                        |
| O2    | POST    | `/onboarding/:id/joining-form/import`       | Onboarding → Edit                             | copy the submitted answers into the draft                                                                 |
| O2    | GET     | `/public/joining-forms/:token`              | public                                        | form definition + the joiner's non-sensitive answers; sensitive ones shown as "saved"                     |
| O2    | PUT     | `/public/joining-forms/:token`              | public                                        | autosave answers                                                                                          |
| O2    | POST    | `/public/joining-forms/:token/submit`       | public                                        | joiner validation set; notify HR                                                                          |
| O3    | POST    | `/onboarding/:id/documents/:slot`           | Onboarding → Edit (+ slot's needs)            | multipart `file`; one per slot; DRAFT / SENT_BACK; returns slots + required count                         |
| O3    | GET     | `/onboarding/:id/documents/:slot`           | Onboarding → View (+ slot's needs)            | streams the file as an attachment; audited                                                                |
| O3    | DELETE  | `/onboarding/:id/documents/:slot`           | Onboarding → Edit (+ slot's needs)            | deletes the file and its bytes (a reused pre-offer file is only unlinked); returns slots + required count |
| 5a-ii | POST    | `/onboarding/:id/documents/:slot/pre-offer` | Onboarding → Edit (+ slot's and item's needs) | `fileId`: a verified pre-offer file of the case's offer into an empty slot, linked (BR-ONB-021)           |
| O4    | GET/PUT | `/onboarding/:id/visa`                      | Onboarding → Edit                             | UAE visa tracker stage with dates                                                                         |

## 8. Events

Built (D8): direct calls through public services in one transaction — submit calls employees
`EmployeesOnboardingWriter.create` and hiring `HiringHandoffService.linkHire`; Hiring calls the listener Onboarding
registers with `HiringHandoffService.onAcceptanceWithdrawn` inside the withdraw transaction (no module cycle).
Published once an event bus exists: `OnboardingSubmitted`
(employee created — Hiring links the offer), `OnboardingApproved` (payroll / notifications), `OnboardingSentBack`.
Consumed: Hiring `OfferAcceptanceWithdrawn` (discard the onboarding, revoke the joining form).

## 9. Threat model

Onboarding collects the most sensitive data in one flow — passport, Emirates ID, Aadhaar, PAN, UAN, bank account,
salary — before the person is even an employee.

- Draft values: the secret fields (passport no., Emirates ID, Aadhaar, PAN, account number, UAN, document details)
  are separate `FieldCipher` strings inside the JSONB; the other answers (names, date of birth, addresses, family)
  are plain, as in the employee tables. Identity, bank and document details are returned masked with Identity &
  bank → View and null without it; salary is null without Salary → View; changing them needs Edit — including a work
  location change that would clear them (security check 2026-12-04, M1). Never in audit or logs (audit records which
  steps changed, not values).
- Accepted offers (ready offers, start from an offer) need Offers → View and full hiring access, so a role limited
  to its own jobs (BR-HIR-022) does not see other jobs' offers (security check 2026-12-04, L2).
- Privilege escalation: the frontend let anyone with the wizard grant Super Admin at once — the backend creates
  the employee as `Employee` and applies the requested role only on approval, privileged roles only by a Super Admin
  (BR-ONB-013); self-approval refused — neither the submitter nor anyone who typed into the case approves it
  (BR-ONB-014). The joiner cannot sign in until approved, and their Microsoft account is linked only then, so one
  person cannot hand out access alone.
- Double hire: one onboarding per offer (unique), offer link checked in the submit transaction (BR-ONB-015).
- Joining form (public, token only, accepts identity and bank data): 256-bit token stored hashed, expiry, revoked on
  discard / withdraw, rate limit + bot check, no echo of saved sensitive values (the frontend reloads Aadhaar / PAN /
  bank into the page for anyone with the link), file type/size checks and scan, audit of open / save / submit, never
  reveals whether a person exists.
- Uploads (O3, decided 2026-12-08): Dropbox for now (`docs/files.md`) — private app folder, files streamed through
  the API after the permission check (never a storage link), type and signature checked, audited (ids, never names).
  Dropbox has **no malware scan**: an accepted, temporary risk until the move to Azure Blob with Defender
  (`docs/security.md`). Identity documents need Identity & bank, pay documents Salary; a discarded case's files
  are deleted.

## 10. Open questions

Decisions for the lead, with a recommendation each, are in `ONBOARDING_PLAN.md` §5 (D1–D14). Short list:

1. D1 — Server-side drafts as a shared onboarding case (one per offer) instead of private per-user drafts?
2. D2 — When does the employee become `ACTIVE`: on approval, on the joining date (needs `core/jobs`), or by hand?
3. D3 — Who may open / continue someone else's draft?
4. D4 — Is the chain's "Manager review" step enforced? (shown as done today, never happens)
5. D6 — Is the system role applied only on approval, and privileged roles only by a Super Admin?
6. D7 — Which validation set wins (wizard vs joining form: age ≥ 18, names without digits, address, passport format)?
7. D10 — decided 2026-12-08: **a warning only** (BR-ONB-019); submit and approval are never refused for a missing
   document.
8. Where do visa tracker, assets, reminder settings and "PF on full wage" live (all dropped at submit today)?
9. Cancelling after submit (no-show): through Offboarding, or a "cancel onboarding" that deactivates the employee?
10. Statutory rates: Kerala PT for every India location? UAE pension contribution base = total salary?

## 11. Build plan

| Step | Scope                                                                                                                                                            | Needs                                                                       |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| O1   | Onboarding case: start (offer / by hand), save, discard, prefill, salary preview, submit → employee, approve / send back / resubmit, list, summary, ready offers | employees public write service; hiring public `linkHire` (offer → employee) |
| O2   | Joining form: link (hashed token, expiry, revoke), public page API, import into the draft; email when `core/mail` exists                                         | rate limiter + bot check on public routes; `core/mail` for the email        |
| O3   | Documents with files, required-documents check (built 2026-12-08); pre-offer documents carried over (hiring 5a-ii PR 4, 2026-12-10)                              | `core/files` — Dropbox for now (`docs/files.md`), Azure Blob + scan later   |
| O4   | UAE visa tracker with dates, asset flags, reminder settings, notifications (submit → approvers, approved → payroll)                                              | `core/notifications`, Compliance reminders                                  |

# Part B — Offboarding

- Reasons: Resignation, Termination, End of contract, Retirement, Other. Notice 0/15/30/60/90 days; last working
  day = resignation date + notice (overridable).
- Only ACTIVE employees without an open case.
- Clearance: Knowledge handover, Assets returned (auto-ticks when all assigned assets returned), Access revoked,
  Finance clearance, HR exit interview.

```mermaid
stateDiagram-v2
  [*] --> CLEARANCE_PENDING: start case (employee OFFBOARDING)
  CLEARANCE_PENDING --> PENDING_APPROVAL: all items done
  PENDING_APPROVAL --> COMPLETED: approve (employee INACTIVE, sessions revoked)
  CLEARANCE_PENDING --> WITHDRAWN: withdraw
  PENDING_APPROVAL --> WITHDRAWN: withdraw
```

**Gap:** no employee self-resignation (employee → TL → HR) in the frontend — open decision 5.
Team Lead view is read-only for direct reports.

Threat model: completing offboarding must revoke sessions immediately.
