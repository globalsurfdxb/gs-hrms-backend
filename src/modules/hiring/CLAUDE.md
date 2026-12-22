# Hiring module

Spec: `docs/modules/hiring.md` — read it first (built step by step, plan in §11). Flow: `flow/src/08-hiring.html`.
Frontend sources (`gs-hrms`): `lib/hiringStore.ts` (every mutation), `lib/hiringTypes.ts`, `lib/hiringAccess.ts`,
`lib/hiringLetters.ts`, `lib/hiringMail.ts`, `lib/hiringHandoff.ts`, `lib/hiringDocs.ts` (pre-offer documents),
`components/hiring/HiringForms.tsx` (validation), `components/hiring/DocCollection.tsx`, `app/hiring/**`,
`app/careers/**`, `app/offer/respond/[token]`, `app/offer/documents/[token]`, `app/my/interviews`, `app/my/referrals`.
Before each step, check the frontend for changes since the commit noted in the spec and update spec + flow.

## Rules specific to this module

- Permissions: `PERMISSIONS.hiring.*` (frontend ids `hiring:requisitions:*`, `hiring:recruiting:*`,
  `hiring:reports:*`). Defaults: Super Admin + HR full; Talent Acquisition Manager all hiring, no delete; Recruiter
  Recruiting only, no delete; Team Lead + Office Admin requisitions only; Employee none. Decide access by permission,
  never by role name (Q21/Q22) — the one exception is the recruiter hand-over, which finds the TA team by designation
  title like the frontend (BR-HIR-021, below). Full hiring access = Jobs → View AND Requisitions → View (`hasFullHiringAccess` in
  `application/hiring-access.ts`, Q22). Anyone else works on their own jobs only (BR-HIR-022): every read and write
  of jobs, applications and candidates goes through `job-scope.where.ts` in the repository; another record is a 404.
- State machines (in `domain/`): requisition, job, application stage/exit, interview, offer — spec §4.
  The frontend store does not guard most status changes; enforce the transitions the UI shows, not the store's.
- Record-level access, in the repository query: Team Lead → requisitions they manage or raised; requisition step
  deciders per BR-HIR-002; panelists → their interviews; referrers → their referrals.
- Raising requisitions (BR-HIR-019, `domain/requester-scope.ts`): without full access only for their own department
  (`employees.department_id`) or one they head (`departments.head_employee_id`), in a location the department works
  in, with themselves as hiring manager. On an edit only a change of department, location or hiring manager is
  checked, so one HR raised for them elsewhere stays editable. `GET /hiring/requisitions/scope` feeds the form.
- Company and location (BR-HIR-072, `checkCompanyLocation`): a company with a `location_id` is chosen only for a
  requisition in that location; checked on create and when an edit changes company or location, never on other edits.
- Designation (BR-HIR-003/020, `checkDesignationChoice`): required when the department has any, or a new title is
  proposed instead. On the last approval the title joins the department through org's public
  `DesignationsService.ensureForApprovedRequisition`, **inside the approval transaction** — the one direct
  cross-module write, decided 2026-11-23 because there is no event bus yet. Move it to an event once one exists.
- Hand-over to Onboarding (step 9, D8): `HiringHandoffService` (hiring.public) is the only way in. Onboarding calls
  `linkHire` inside its submit transaction (accepted, unlinked offer only — else 409 `onboarding.offer_linked`;
  offer event "Hired as …", job event "Onboarding started for …", audit `offer.hire_linked`; the position was counted at
  acceptance, so nothing is counted again — BR-HIR-018). The offer response names the employee (`employee`). Withdraw acceptance calls the listeners registered with
  `onAcceptanceWithdrawn` through `OffersRepository.change({ also })`, inside the withdraw transaction — Hiring
  never imports Onboarding.
- Jobs (step 2): only Jobs permission holders reach them; without full access only their own jobs (recruiter or
  hiring manager). Create, status and changing the details (BR-HIR-048, `applyJobEdit`: DRAFT / OPEN / ON_HOLD only,
  designation fixed once someone was hired) need full access. Recruiter hand-over (BR-HIR-021, `domain/recruiter.rules.ts`):
  the TA Manager and the TA team are found by **designation title**, as the frontend does (Q21) — a job created by
  anyone but the TA Manager or a Super Admin is saved with `taManagerId` and the TA Manager as its recruiter until
  they choose another (BR-HIR-073, 2026-12-17); only Super Admin / a TA Manager (or full access on a job with no TA
  Manager) chooses or changes it. Title, company,
  department, location, positions, budget and hiring manager are read from the requisition — never copy them.
  Every job change writes a `JobEvent` (History tab, append-only by trigger) and an audit row in one transaction.
- Candidates (step 3): full access sees every candidate; others only candidates on their own jobs, with only those
  applications, and must add new ones onto one of their jobs. Duplicate = same email or last-9 phone digits → 409
  `candidate.duplicate` with `details.candidateId` — no details (and no match in `/duplicates`) when the caller may not
  see that candidate. Applications only to OPEN jobs. Pipeline
  rules live in `domain/application.rules.ts`; a SENT offer blocks exits and leaving OFFER (`offerSent`, counts SENT
  offers). Notes and stage history are append-only by trigger.
- Correcting a candidate (BR-HIR-047, `PATCH /hiring/candidates/:id`): `applyCandidateEdit` re-runs the adding rules;
  location, currency, consent, tags and notes never change there; the duplicate check skips the candidate; unsent
  emails (DRAFT / QUEUED / FAILED) follow a new name or address, but one with a private link is **skipped** on a new
  address (never send a signing link to an edited address); audit lists field names, never values.
- Interviews (step 4, BR-HIR-010, `domain/interview.rules.ts`): typed in the location's local time, stored as
  instants (`shared/time/wall-clock.ts`); scoped through the application (BR-HIR-022); scheduling moves the candidate
  forward in the same transaction (`ApplicationsRepository.applyChange`); a panel clash is a warning, never a refusal,
  and never reveals the other interview. `/me/interviews` and `/me/referrals` are `@SignedIn` and always about the
  caller — no contact details, salary or stage history there. `/me/candidates/:id` (BR-HIR-049) is the panelist's
  read-only candidate view: found only through panel membership in the query (`candidateForPanelist`), only the
  applications and interviews the caller is on; never widen it to the `/hiring` candidate scope or add contact,
  salary, source, notes or history fields. Panel membership counts only interviews not cancelled, on an application
  open, on hold or ended less than 30 days ago, of a candidate not removed (BR-HIR-056, `panelAccess`).
- Salary (current/expected/offered) only for full hiring access + that job's hiring manager and recruiter — omit the fields
  otherwise; never in audit amounts or logs (spec Q8); a view of a record with salary writes an audit row.
- Pre-offer documents (step 5a) gate offer creation (VERIFIED or WAIVED); their files are identity documents.
  Split (D1, 2026-12-03): **5a-i built** — one `DocRequest` per application with the country checklist
  (`domain/document.rules.ts`), HR request / request again / waive / reopen under
  `/hiring/applications/:id/documents`, scoped through the application; refused once an offer exists. **5a-ii**
  (Q18–Q20 decided 2026-12-10, plan `PREOFFER_DOCS_PLAN.md`): files go through `core/files` as `PREOFFER_DOCUMENT`
  (Dropbox, **no malware scan — accepted risk**; PDF / PNG / JPG only, ≤5 per item; no uploader employee), always
  streamed through the API, never a storage link; the candidate never downloads them (D7). **PR 1 built** — the
  candidate's link (`api/documents-link.controller.ts`, `application/documents-link.service.ts`,
  `domain/document-link.ts`): token in `X-Docs-Token`, hashed (same scheme as the offer link), new on request /
  request again / reopen and returned once as `linkUrl`, works 14 days from issue but never before the "send by" day
  (L1, BR-HIR-054, `linkLastDay` — the same 404 after), dead once VERIFIED / WAIVED / DECLINED, when the
  application ends or an offer exists; every candidate write locks the request row and re-checks the rules; audited
  as "Candidate (documents link)" with the IP, draft answers by field name only. **PR 2 built** — HR's review (`domain/document-review.ts`, D1): verify /
  send back each item with files and the referral while SUBMITTED, then `review/complete` → VERIFIED or NEEDS_CHANGES,
  all under the request's row lock; downloads streamed with `nosniff`, audited. **PR 3 built** — the three
  documents emails (rules DOCS_REQUESTED / DOCS_NEEDS_CHANGES / DOCS_VERIFIED, ASK) through `forEvent` after each
  action; NEEDS_CHANGES issues a new link (only hashes are kept, so an email can only carry a link made then); a new
  link, waive, decline or verified skips waiting documents emails. D5: submit / decline queue `hiring.docs.notice`
  to the job's recruiter (else TA Manager) — internal, never the documents, referral or decline reason. Q20:
  `hiring.preoffer-files.purge` (daily 03:40) deletes files 90 days after a REJECTED / WITHDRAWN application's latest
  exit, re-checked under the row lock; the request stays; never a file an employee owns. **PR 4 built** — onboarding reuse
  (Q19): `HiringHandoffService.preOfferDocuments` gives onboarding the items, files and referral; onboarding links
  the same stored files into its slots (never copies) and gives the verified ones to the employee on submit.
- Candidate CV (step 7, BR-HIR-053, decided 2026-12-10, `domain/candidate-cv.ts`): one current CV per candidate
  (`candidates.cv_file_id` → a `CANDIDATE_CV` stored file through `ModuleFilesService`), PDF or DOCX only (no .doc:
  macros, no malware scan). A new one replaces it — the old file is removed last in the same transaction, under the
  candidate row lock. `cvName` follows the file (409 `candidate.cv_file` on a rename). Download: Candidates → View
  scoped, or a panelist through `/me/candidates/:id/cv` (found only through panel membership, as BR-HIR-049) — never
  widen it. Audit ids and sizes, never the file name. Deleted with the candidate's data (Q10, below).
- Retention (Q10, decided 2026-12-11, BR-HIR-055, `domain/candidate-retention.ts`): personal data is removed 12 months
  after the last activity once every application ended rejected / withdrawn — daily job `hiring.candidates.retention`
  (03:50), or by HR on request (`POST /hiring/candidates/:id/remove-data`, Candidates → Delete + full access).
  `CandidateRetentionRepository.remove` clears everything in one transaction under the row lock; the row stays as
  "Removed candidate" (`removedAt`) so counts hold. Notes and stage notes may only be **blanked** — the append-only
  triggers allow that one update; never widen them. Removed candidates leave lists, counts and duplicates and refuse
  every write (`assertNotRemoved`, 409 `candidate.removed`). Audit counts only; `candidate.created` audits field
  names, never values. A Prisma `every` with `exit: { in }` lets a NULL exit through — keep `not: null`.
- Candidate feedback (Q28, decided 2026-12-11, plan `INTERVIEW_FEEDBACK_PLAN.md` D1–D12): the **candidate's** review of
  their interview — never the interviewer's scorecard of the candidate (Q5). Every name says "candidate feedback"
  (`candidate_feedback_*`, `/hiring/candidate-feedback/…`); keep Q5 apart. B1 built: forms in Operations → Settings
  (`hiring:operations:settings`, no new permission; `domain/candidate-feedback-form.ts`, BR-HIR-057/058) — every save
  is the next version, and versions, questions and choices are never updated (trigger); one default, never archived;
  delete only a form nothing used, else archive. Plain text only. Audit names, counts and version numbers, never the
  question text. B2 built: the job's form and rounds (BR-HIR-059, `checkJobFeedback`) — a job detail (BR-HIR-048);
  left out on create = the default form, null = none; a job keeps an archived form it had, but none is chosen anew.
  B3 built: completing an interview (only once started, D10 `assertStarted`) makes a request **in the same transaction**
  when the job asks for that round (BR-HIR-060, `CandidateFeedbackRequestsService.onComplete`); the link is a hashed
  token in `X-Feedback-Token` (`api/candidate-feedback-link.controller.ts`), 14 days, the same 404 for every dead link,
  answered once under the row lock (BR-HIR-061/062). Answers and remarks only for full access, selected in the query
  (BR-HIR-063) — never widen it to the recruiter, hiring manager or panel. Retention closes requests and blanks remarks
  (BR-HIR-065). Never audit or log the token, a choice or the remarks. B4 built (BR-HIR-064): the
  request email (`FEEDBACK_REQUESTED`, ASK) after complete and resend carries the link; waiting feedback emails are replaced
  **per request** (`candidate_feedback_request_id`) — never by application, which would kill another round's only copy of
  its link; the reminder (`FEEDBACK_REMINDER`, OFF, daily 09:15) carries no link and needs the first email sent;
  `{{feedback.notice}}` is an optional field (never missing). B5 built (BR-HIR-066, `domain/candidate-feedback-results.ts`):
  the summary and CSV (Hiring reports + full access) and a job's totals (Jobs, scoped, 404 otherwise) — anonymous, per
  form version, counts hidden below 3 answers; the results query never selects a name or the remarks — keep it so.
- Offers (step 5, `domain/offer.rules.ts`, `OffersRepository.change`): one offer per application (D6); company,
  location and currency come from the requisition, the total is computed — never from the client. Transitions only
  per `OFFER_TRANSITIONS` (BR-HIR-027). No create / send / accept on a CLOSED or FILLED job (D7). The letter comes
  from the current template (step 6a, below; values escaped); send needs no empty field. Accept,
  decline and withdraw acceptance change offer, application (`applyChange`), job `filled`/status and history in
  **one transaction**, each guarded by `updatedAt` / `filled`. HR records answers on SENT offers only, after expiry
  too (BR-HIR-028, Q6). Audit offer actions without amounts; `offer.salary_viewed` on a detail read with salary,
  `offer.salary_list_viewed` (offer ids) once per list page that showed totals. The list never carries the lines.
- Careers page (Q29 B1, tech lead 2026-12-14, plan `JOB_DISTRIBUTION_PLAN.md`, BR-HIR-067, `domain/careers.ts`):
  `GET /api/public/careers` and `/:code`, public — OPEN and `listed` jobs whose closing date is today or later in the
  job's location. `CareersRepository` selects **only** the public fields (D4) — never add the budget, requisition,
  people, internal ids or candidates. Every job not shown is the same 404 `careers.job_not_found`. `listed` is a job
  detail (BR-HIR-048); existing jobs start unlisted, new ones listed. Jobs reach the boards by hand (no board APIs).
  Applying (B2a, BR-HIR-068, `domain/careers-apply.ts`, `api/careers-apply.controller.ts`): open only while a malware
  scanner and Turnstile are configured (`CareersService.applyOpen`) — the one exception is
  `CAREERS_ALLOW_UNSCANNED_CVS`, a temporary accepted risk until the move to Azure (decided 2026-12-15): without a
  scanner CVs are stored NOT_SCANNED.
  Remove it once a scanner runs; never store a public CV unscanned while a scanner is configured (`scansCvs`).
  `CareersApplyGuard` checks the job and the Turnstile token before the body is read. The CV is a `CAREERS_CV` saved
  with `scan: scansCvs`; the application is an `InboundApplication` (HR's inbox, B2b) — never a candidate until HR
  accepts it. Every valid request gets the same 202, also when a limit drops it; audit ids and the IP, never the
  name, email, phone or message. The inbox (B2b, BR-HIR-069, `InboundApplicationsService`): Candidates → View / Add,
  scoped through the job in the query (`jobInScope`); accept and discard run under the row lock in
  `InboundApplicationsRepository.decide`. Accept makes the candidate with `CandidatesRepository.createIn` or adds the
  match with `ApplicationsRepository.createIn` in that one transaction; a match never has its details changed (D5)
  and a match the caller may not see is refused unnamed. The CV is **copied** to a `CANDIDATE_CV` (`attachCvIfNoneIn`)
  so the application's file can be deleted on its own; never point a candidate at a `CAREERS_CV`. B2c (BR-HIR-071):
  the confirmation email (`CareersReceiptService`, rule `APPLICATION_RECEIVED`, default OFF) is Automatic or Off only
  (`modeAllowed`) — never a draft, never in the candidate mail log, no link, once per application (`receipt_sent_at`
  claimed under the address's advisory lock) and at most one a day per address; it never fails or changes the apply
  answer. Retention (`CareersRetentionService`, daily 03:55, `domain/careers-retention.ts`): accepted / discarded 30
  days after the decision, NEW 6 months after the job closed (no history or change since), NEW with an infected CV
  after 30 days — row first, then the CV, under the row lock. Removing a candidate deletes the applications accepted
  into them. Board postings (B3, BR-HIR-070, `domain/job-posting.ts`, `JobPostingsService`): a record only — never call a
  board. Jobs → View (scoped) to see; Jobs → Edit + full access to record (OPEN job), correct (LIVE) or mark removed
  (TAKEN_DOWN / MISTAKE, final). Never deleted (trigger `job_postings_keep`). Each write locks the job row FOR SHARE
  and writes a job History entry and an audit row. `takeDown` (LIVE on a job not OPEN) and `repost` are worked out
  in the domain, never stored.
- Public routes (careers, offer link, documents link) live in their own controllers with `@Public()` + reason; never reveal
  whether a person is already on file. Offer link (step 6b, `api/offer-link.controller.ts`, BR-HIR-014/034): 256-bit
  token in the `X-Offer-Token` header (never the URL — request logs record URLs), only its SHA-256 stored
  (`application/offer-link.token.ts`), shown to HR once in the send response; send again issues a new one, withdraw
  clears it. Every invalid link is the same 404. The candidate answers through `OffersService.answer` — the same
  transaction as an HR answer — as actor "Candidate (offer link)" with the IP audited. The signature PNG stays in the
  DB and is never returned; signed PDFs are made on demand (`letterFile`).
- Letters (step 6a, BR-HIR-029…033): `letter_templates` are append-only versions per slot (location, or
  `location:company` while the location keeps letters per company); `letter_settings` per location (per company,
  signatory, legal entity, footer; no row = `defaultSettings`). Template choice company → location → built-in
  (`domain/letter-document.ts` `resolveTemplate`). Every HTML from a client (template save / upload, HR's hand edit of a
  DRAFT letter) goes through `shared/security/html-sanitizer.ts` (`clean` in `letters.service.ts`) before it is
  stored; letters themselves are rendered by the server and kept as a snapshot with version and signatory. Templates
  and settings need Operations → Settings (`hiring:operations:settings`, Q3; Edit to change). PDFs
  come from `core/pdf` (Gotenberg, JS off, no network), on demand, salary access, audited — never log their content.
- Candidate email (step 8b, BR-HIR-035…042, `domain/mail-templates.ts`, `application/mail-*.service.ts`): bodies are
  **plain text**; the server fills the fields (`renderMail`, one pass) and makes the HTML with everything escaped
  (`mailHtml`) — never accept HTML or browser-filled text for an email. Built-ins (`tpl-*`, frontend ids) keep their
  text in code until edited. `{{recruiter.name}}` is the job's recruiter; a recruiter change
  re-fills the job's DRAFT / FAILED emails (BR-HIR-074, `followRecruiter`, in `JobsRepository.changeRecruiter`) —
  never QUEUED ones, which are with the send job. Private links are masked (`[offer link]`) in
  stored bodies and kept encrypted in `linksCipher` until sent. An action asks for its email with
  `MailOutboxService.forEvent` **after** its transaction commits (ASK → DRAFT in the outbox, AUTO → queued, a missing
  field → DRAFT) and returns it as `mail`; it never fails the action. Which actions email: `stageMailKey`, interview
  scheduled / rescheduled, offer sent (BR-HIR-043), the pre-offer documents actions (5a-ii PR 3); a new or withdrawn offer link skips the waiting offer emails.
  The joining form email (onboarding O2 B2, BR-ONB-024) is not a stage rule: onboarding asks through
  `HiringHandoffService.joiningFormMail` → `MailOutboxService.joiningForm`, always a DRAFT from `tpl-joining`
  (trigger `JOINING_FORM`) to the candidate alone; `joiningFormClosed` and withdraw acceptance skip a waiting one.
  Delivery is the `hiring.mail.send` job (idempotent, keyed by message id). Templates, stage emails and
  settings: Operations → Settings (Q3); the log: full access; a candidate's emails, outbox, compose, send,
  skip: candidates permission, scoped through the application. Never log or audit a body.
- Dashboard and reports (step 9a, BR-HIR-044…046, `domain/hiring-reports.ts`, `infrastructure/hiring-reports.repository.ts`):
  read-only. The repository loads narrow, scoped facts (never contact details or amounts); the figures are worked out
  in the domain. Dashboard = `@SignedIn` + a section per permission (D1); reports = Hiring reports + full access (D2);
  the CSV export goes through `csv.ts`, audited, throttled.
- Expiry (Q2 + Q15, 2026-12-07, `application/hiring-expiry.service.ts`, queue `hiring.expiry`, hourly): SENT offers
  → EXPIRED after the expiry date (BR-HIR-050), then OPEN / ON_HOLD jobs → CLOSED after the closing date
  (BR-HIR-051), each in its location's calendar, actor `SYSTEM_ACTOR`, one guarded transaction per record. A job with
  a SENT offer is left open (D7) — `NO_OFFER_OUT` is checked in the read and again in the close's write. EXPIRED behaves like SENT for HR (record the answer, withdraw the link, blocks exits —
  `isOut`). EXPIRED → SENT only through the extension (BR-HIR-052, `OffersService.extend`): a new date, the letter
  prepared again (it prints the date; a hand-edited letter only with `replaceEditedLetter: true`, else 409
  `offer.letter_edited` — the screen asks first), a new link and the
  Offer sent email again. Send refuses an EXPIRED offer or a passed expiry date (409 `offer.expiry_passed`); create
  refuses a past expiry date — never let an offer go out with a passed date. Open / resume / reopen need a closing date of today or
  later; reopen may carry a new one. Never let a client set EXPIRED or an auto-close.
- Audit module name: `Hiring`. Business rules BR-HIR-001… with unit tests named after the id.

## Do not

- Set an application to HIRED except through an accepted offer (BR-HIR-013).
- Let a client set `FILLED` on a job — the system sets it from `filled` vs `positions`.
- Import onboarding/employees: Onboarding calls in through `HiringHandoffService`, never the other way.
