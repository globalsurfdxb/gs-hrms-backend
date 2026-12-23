# Private file storage

`core/files` stores private files behind a provider interface. PostgreSQL (`stored_files`) holds provider-neutral
metadata and who may reach each file; storage keys and credentials never leave the backend. Files are always
streamed through the API after a permission check — no storage link is ever returned.

| `FILE_STORAGE_PROVIDER` | Where new files go                                                                |
| ----------------------- | --------------------------------------------------------------------------------- |
| `disabled` (default)    | Nowhere: uploads return 503 `file.storage_disabled`                               |
| `dropbox`               | Dropbox App Folder — the hosted store for now (decision below)                    |
| `local`                 | A folder on this machine (`FILE_LOCAL_DIR`, default `.local-files/`, git-ignored) |

`local` is for development and the e2e tests only; the app refuses to start with it in production. A stored file is
read from the provider it was written to, as long as that provider is still configured.

## Decision: Dropbox for now (2026-12-08)

The hosted backend stores files in Dropbox; Azure Blob with a Defender malware-scan gate (`docs/security.md` §3) is
parked until the move to Azure. Onboarding documents — including passport, Emirates ID, Aadhaar, PAN and bank
copies — go to Dropbox too. Dropbox has **no malware scan** (the type and signature checks do not detect malware), so
this is a temporary, accepted risk: revisit it before real employee documents are stored.

**Candidates' pre-offer documents (decided 2026-12-10, hiring Q18):** the same applies to the files candidates upload
on their documents link (passport, Aadhaar, PAN, payslips of people who are not employees yet) — Dropbox, no malware
scan, PDF / PNG / JPG only. HR downloads them through the API as attachments (`nosniff`); open them in the browser's
viewer. Files of candidates who are not hired are deleted 90 days after the application ends (Q20).

**The joiner's papers (decided 2026-12-23, onboarding O2 uploads, BR-ONB-025):** the same again for the files a new
joiner attaches on their joining form link — straight into the case's document slots (purpose `ONBOARDING_DOCUMENT`,
no uploader employee), Dropbox, no malware scan, PDF / PNG / JPG only (photos PNG / JPG). The joiner never downloads
them; HR does, through the case's document routes. At the move to Azure, these, the pre-offer documents and the
careers CVs get the scan back.

## Malware scan (job distribution B0, 2026-12-14)

Files taken from **anyone** — the careers apply form (B2) — are scanned by **ClamAV** (D6 in
`JOB_DISTRIBUTION_PLAN.md`). Files from known people (HR, employees, a candidate on their private link) are not: an
accepted risk, as above. Each file has a `scan_status`:

| `scan_status` | Meaning                                                     | Served?                      |
| ------------- | ----------------------------------------------------------- | ---------------------------- |
| `NOT_SCANNED` | From a known person; every file stored before B0            | Yes                          |
| `PENDING`     | Saved with `scan: true`, waiting for ClamAV                 | No — 409 `file.scan_pending` |
| `CLEAN`       | ClamAV found nothing                                        | Yes                          |
| `INFECTED`    | ClamAV found malware; the bytes were deleted, the row stays | No — 409 `file.infected`     |

- The careers apply form (hiring B2a, BR-HIR-068) is the first user: purpose `CAREERS_CV`, no uploader employee
  (a database check allows that only for `PREOFFER_DOCUMENT`, `CAREERS_CV` and the joiner's `ONBOARDING_DOCUMENT`), and the form is open only while a
  scanner is configured (`ModuleFilesService.scanAvailable`).
- A module saves such a file with `ModuleFilesService.record(tx, file, { …, scan: true }, ctx)` and, after its
  transaction commits, calls `requestScan(fileId)`. The job `files.scan` (`application/file-scan.service.ts`) reads
  the bytes from the store, streams them to clamd (`INSTREAM`, `infrastructure/clamav.scanner.ts`) and records the
  answer with an audit row as the system (`file.scan_clean` / `file.infected` with the signature name). An infected
  file's bytes are deleted in the same transaction. The module reads the status from the row (e.g. to block an
  application).
- No answer (ClamAV down, timeout, an error line) fails the job, which is retried (5 times, from 60 s). Every
  10 minutes `files.scan-sweep` queues files still pending after 5 minutes.
- Without `CLAMAV_URL` such files stay `PENDING` — never served, never marked clean — and a warning is logged once.
- Only the bytes go to ClamAV; logs and job data carry file ids only. A database check keeps `scanned_at` set exactly
  when the answer is `CLEAN` or `INFECTED`.

**ClamAV hosting** (parked until the move to Azure, decided 2026-12-15 — a Render private service is paid, and a
scanner on Azure cannot be reached privately from Render). Meanwhile `CAREERS_ALLOW_UNSCANNED_CVS=true` on the hosted
backend opens the careers apply form without a scanner and stores those CVs `NOT_SCANNED` (temporary accepted risk,
hiring BR-HIR-068); remove it once a scanner runs — CVs taken meanwhile stay `NOT_SCANNED`. When it is set up: run the `clamav/clamav:stable` image as a private service next to the backend
(Render private service, about 1–2 GB of memory for the signatures, which it updates itself with freshclam) and set
`CLAMAV_URL=tcp://<host>:3310` on the backend. Port 3310 must never be reachable from the internet. On Azure, Defender
for Storage can replace it (below).

## Local development and tests

In `.env`:

```text
FILE_STORAGE_PROVIDER=local
```

Files land in `.local-files/` (one file per generated id). Nobody needs Dropbox credentials locally. ClamAV runs
in Docker (`npm run services:up` or `db:up`; `CLAMAV_URL=tcp://localhost:3310`); its first start downloads the
signatures and takes a few minutes. The e2e tests use a stand-in clamd (`test/platform/file-scan.e2e-spec.ts`). The e2e tests
always use the local store in a temporary folder (`test/setup-env.ts`), whatever `.env` says.

## Dropbox setup

1. In the Dropbox App Console, use **Scoped access** and **App folder** access. Enable `files.content.read`,
   `files.content.write`, `files.metadata.read`, and `files.metadata.write`. `account_info.read` is not required.
2. Put `DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET` in the local ignored `.env` file. Run
   `npm run files:dropbox:authorize`, approve the app while signed in to the Dropbox account that will own the HRMS
   files, then copy the returned refresh token.
3. On the backend host set `FILE_STORAGE_PROVIDER=dropbox`, `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET` and
   `DROPBOX_REFRESH_TOKEN`, after the database migrations are deployed (`npm run db:deploy`).

Never use a generated short-lived access token as `DROPBOX_REFRESH_TOKEN`. Never put credentials in source control or
send them in chat.

## API

`/api/files` serves **employee files** (`purpose = EMPLOYEE_FILE`), within the caller's employee data scope (own
record; direct reports with Team Directory; everyone with Directory), 404 outside it:

- `POST /api/files` — multipart field `file`; optional `ownerEmployeeId` (edit scope). Defaults to the caller.
- `GET /api/files` — the caller's files; optional `ownerEmployeeId` (view scope).
- `GET /api/files/:id/download` — streamed as an attachment (`Cache-Control: private, no-store`, `nosniff`).
- `DELETE /api/files/:id` — deletes the bytes, then the metadata.

Uploads are limited to 10 MB and PDF, PNG, JPG, DOC or DOCX; the extension, the declared type and the file's first
bytes must agree. Uploads, downloads and deletes are audited in the same transaction as the change (ids, sizes and
types — never file names or contents).

**A module's files** (`ONBOARDING_DOCUMENT`: an onboarding case's documents, which exist before the employee does, so
`ownerEmployeeId` may be null; `PREOFFER_DOCUMENT`: a candidate's pre-offer documents, hiring step 5a-ii; `CANDIDATE_CV`: a candidate's current CV,
hiring step 7, PDF or DOCX only) are never
served by `/api/files`; the module's own routes serve them under its permissions. A database check keeps every
`EMPLOYEE_FILE` tied to an employee; another keeps an uploader employee on every file except `PREOFFER_DOCUMENT`
(the candidate uploads those on their link — the audit actor is "Candidate (documents link)" with the IP), `CAREERS_CV`
and an `ONBOARDING_DOCUMENT` the joiner attached on their joining form ("Joiner (joining form)", with the IP). A module
may accept fewer types than `checkUpload`'s default (`checkUpload(file, ['.pdf', '.png', '.jpg', '.jpeg'])`).

Modules use `ModuleFilesService` (exported by `FilesModule`, `application/module-files.service.ts`):

- upload — `checkUpload`, then `put` (bytes into the current store), then `record` inside the module's own
  transaction (file row + audit row with the module's change); `abandon` the bytes if that transaction fails;
- delete — `remove` as the last step of the module's transaction: the row and its audit row, then the bytes, so a
  failed delete rolls everything back and deleting again is safe;
- read — `read` (bytes, then a `file.downloaded` audit row); `assignOwner` hands files to an employee
  (`file.owner_assigned`).

Onboarding (O3) is the first user: `/api/onboarding/:id/documents/:slot` (`docs/modules/onboarding-offboarding.md`).

## Later: Azure Blob

When the backend moves to Azure: add an Azure Blob provider behind `FileStorageProvider` (Managed Identity, private
container), Defender for Storage writing the same `scan_status` (served only once it has passed the file), then copy each
Dropbox object to Blob and update `provider` and `storage_key`. Keep the Dropbox settings until every file is moved.
