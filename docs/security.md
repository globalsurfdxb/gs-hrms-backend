# Security

Target: **OWASP ASVS Level 2**. The system stores identity documents, bank and salary data for staff in the UAE
(PDPL) and India (DPDP Act 2023). Assume every layer can fail and make the next one hold.

## 1. Identity and sessions

- **Microsoft Entra ID only** in production (all staff have M365). Single tenant; MFA and Conditional Access are
  enforced by Entra. No passwords are stored, except the temporary ones described below until Entra is live
  ([ADR-0009](adr/0009-temporary-password-sign-in.md)). Emergency access uses tenant break-glass accounts, not an app backdoor.
- Authorization-code flow with PKCE via MSAL Node (`core/auth/providers/entra.provider.ts`). MSAL validates the
  ID token; we additionally pin the tenant id and nonce, and check `state`.
- Accounts are matched on Entra **object id (`oid`)**. Email is used once, to link an unlinked HRMS employee on
  first sign-in — and only once the employee may sign in, so a joiner's work email corrected before approval never
  stays linked to whoever held the old address.
- Sessions are server-side (`sessions` table). The cookie holds a random 256-bit token; the database stores only
  its SHA-256 hash. Cookie: `__Host-hrms_sid`, httpOnly, Secure, SameSite=Lax.
- Only `ACTIVE` and `OFFBOARDING` employees sign in (`core/auth/sign-in-status.ts`): a joiner (`ONBOARDING`) only
  after a second person approved the onboarding, an `INACTIVE` employee never.
- Idle timeout 30 min, absolute 12 h. A session dies immediately when the employee may no longer sign in.
  Call `SessionService.revokeAllForEmployee` on offboarding and on role change.
- **Dev login** (`POST /api/auth/dev/login`) exists for local work and tests. It is refused when
  `NODE_ENV=production` — by env validation at boot and again at runtime.
- **Temporary passwords until Entra** ([ADR-0009](adr/0009-temporary-password-sign-in.md)): an admin can give an
  employee a password, or make a new person an ACTIVE account with one (`/api/accounts`, Roles & Permissions,
  BR-AUTH-004: the role at most the admin's own; only a Super Admin makes or manages Super Admin and HR accounts).
  Stored only as a salted scrypt hash (`password_credentials`), never logged or audited; a generated one is shown once. The email + password form gives
  the same 401 for every failure and always runs a hash check, so neither the answer nor its timing shows which
  accounts exist; 5 wrong passwords lock the account for 15 minutes. Setting or removing a password ends the
  person's sessions. The seeded demo accounts share `DEV_LOGIN_PASSWORD` while `AUTH_DEMO_ACCOUNTS` is on — turn
  it off once real accounts are in use.

## 2. Access control (the biggest real risk)

- **Deny by default.** `PermissionsGuard` refuses any route without `@Public`, `@SignedIn` or
  `@RequirePermission`. `test/security/route-guards.e2e-spec.ts` fails CI if one is missing.
- Permission keys match the frontend catalogue (`lib/access.ts`): `<feature>` = View, `<feature>#add|edit|delete`.
- **Record-level rules** belong in `application/` policies and are tested per role:
  - Team Lead → direct reports only; Employee → self only.
  - Nobody decides their own request; approver resolution comes from the workflow engine.
  - Interviewers see only candidates they are assigned to.
  - Salary data → HR/Super Admin and the job's hiring manager only.
- **Scope in the query.** Repositories filter by `DataScope`; never load-all-then-filter.
- **Return 404, not 403**, when the caller must not learn that a record exists (another employee's request).
- **Mass assignment** is blocked globally (`forbidNonWhitelisted`). DTOs never contain `role`, `status`,
  `employeeId`-of-self or salary fields unless the endpoint is specifically for changing them.

## 3. Data protection

- TLS everywhere (Front Door → App Service → Postgres `sslmode=require`).
- Encryption at rest by Azure (disks, backups, Blob).
- **Field encryption** for passport no., Emirates ID, Aadhaar, PAN, bank account/IBAN: AES-256-GCM via
  `FieldCipher`. Blind index (HMAC) for exact-match search. Keys are in Key Vault, surfaced to the app through
  Key Vault references; rotation adds a new key version prefix (`v2.`) and re-encrypts in a job.
- **Masking**: list and detail views return `mask(value)` unless the caller has the reveal permission;
  every reveal is audited.
- **Files**: private container, random blob names, permission check before issuing a ≤5-minute user-delegation
  SAS, Defender for Storage malware scan before a file becomes downloadable, content-type sniffing, size limits.
  **Until the move to Azure** (decision 2026-12-08, [files.md](files.md)): a private Dropbox App Folder, files
  streamed through the API after the permission check, type and size checks — and no malware scan, an accepted
  temporary risk that includes identity documents — also candidates' pre-offer documents (hiring Q18, 2026-12-10).
  Files taken from **anyone** (the careers apply form) are the exception: ClamAV scans them and they are served only
  once `scan_status` is `CLEAN`; an infected file's bytes are deleted (job distribution B0, [files.md](files.md)).
- **Logs**: pino redacts cookies and auth headers. Never log bodies or personal data.
- **Non-production** uses fictional seed data only. Production data is never copied to dev/staging.
- **Retention**: candidate data deleted/anonymised after the consent period; audit kept per policy.

## 4. Input, output and rendering

- Validation on every DTO (class-validator), body limit 1 MB, uploads via dedicated endpoints with their own limits.
- SQL only through Prisma or `$queryRaw` tagged templates. `$queryRawUnsafe` is forbidden.
- **CSV/formula injection**: all exports through `shared/security/csv.ts`.
- **Stored HTML** (offer-letter and email templates): sanitise on save; Gotenberg renders with JavaScript disabled
  and no network access (prevents SSRF from templates).
- **PDF converter address**: Gotenberg must never be open to the internet. Run it internal-only (private network),
  or, on a public address, with basic authentication (`--api-enable-basic-auth`, backend `GOTENBERG_USERNAME` /
  `GOTENBERG_PASSWORD`); production refuses an https converter without a password.
- Error responses never include stack traces or internal messages.

## 5. Public surfaces

| Endpoint                                                                       | Controls                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Careers page `/careers` (API `/api/public/careers`)                            | list and job page (Q29 B1): read-only, only open, listed jobs before their closing date; public fields only (no budget, names, internal ids or candidates); every job not shown is the same 404 as an unknown code; 60 a minute per IP; cacheable a minute. Apply `POST /:code/apply` (B2a, BR-HIR-068): open only with Turnstile and a malware scanner configured (else 503) — **temporary accepted risk until the move to Azure (decided 2026-12-15): `CAREERS_ALLOW_UNSCANNED_CVS=true` opens it without a scanner, CVs stored `NOT_SCANNED` and shown so to HR**; job shown and Cloudflare Turnstile token checked before the body is read (`CareersApplyGuard`); HRMS origin; 5 requests a minute per IP, 30 applications an hour per IP and 3 a day per email (dropped silently); consent to the current notice; CV PDF / DOCX ≤5 MB by content, stored `PENDING` and malware-scanned when a scanner runs (ClamAV, core/files `scan: true`) — never served until CLEAN, deleted if infected; always the same 202, never "already applied"; nothing becomes a candidate until HR accepts it; audited with the IP, ids only                                                                                                                                                                                                                              |
| Offer response `/offer/respond/:token` (API `/api/public/offer`)               | 256-bit token stored hashed, sent in the `X-Offer-Token` header (not the URL), shown to HR once, new on resend, cleared on withdraw; same 404 for every invalid link; expires with the offer (location timezone); single response; per-IP rate limit; origin check on answers; view/download/answer audited with IP                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Pre-offer documents `/offer/documents/:token` (API `/api/public/documents`)    | as the offer link: 256-bit token stored hashed, in the `X-Docs-Token` header, shown to HR once, new on every request / request again / reopen; dead once verified, waived or declined, when the application ends or an offer exists; same 404 for every invalid link; per-IP rate limits (uploads 20 a minute); the link is checked before an upload's body is read (`DocsLinkGuard`); origin check on writes; no bot check (D4, the token is the key); uploads PDF / PNG / JPG ≤10 MB checked by content, ≤5 per item, **no malware scan** (Dropbox, accepted risk); the candidate never downloads files; every open and change audited with IP                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Feedback `/feedback/:token` (API `/api/public/candidate-feedback`)             | as the offer link: 256-bit token stored hashed, in the `X-Feedback-Token` header, shown to HR once, new on resend (old one dead); dead once answered, skipped, 14 days after issue or when the candidate's data is removed; same 404 for every invalid link; per-IP rate limits (30 opens, 10 submits a minute); origin check on submit; no bot check (D7, the token is the key); answered once under a row lock; plain-text remarks ≤1,000; shows only company, job title, round and date; every open and the submit audited with IP (Q28)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Joining form `/onboarding/form/:token` (API `/api/public/joining-form`)        | as the offer link: 256-bit token stored hashed, in the `X-Joining-Token` header, shown to HR once, a new link kills the old one (answers kept); HR can stop it; dead after the last day (due date + 7, at most the joining date) and once the onboarding is submitted, approved or discarded; same 404 for every invalid link; per-IP rate limits (30 opens, 40 saves, 10 submits a minute); origin check on writes; no bot check (O2, decided 2026-12-22, the token is the key); every write re-checks the link under the form's row lock; identity and bank numbers sealed with `FieldCipher` and never sent back, not even masked; no answers after submit; answers wiped on discard, withdraw and approval; every open, save (section names only) and submit audited with IP; the joiner's papers (BR-ONB-025) go straight into the case's own slots — PDF / PNG / JPG up to 10 MB checked by content, 20 a minute, the link checked before the body is read, only the joiner's slots (never pay documents), only their own files changed and none downloaded from the link, unscanned while no scanner runs (as the pre-offer documents, docs/files.md); the joining email (B2) goes to the candidate's address on file alone (no CC / BCC), the link masked in the stored text and sealed until sent, and a waiting one is skipped once its link stops |
| SSO login/callback                                                             | strict rate limit, state + nonce + PKCE, same-site relative `returnTo` only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Email + password sign-in `/api/auth/password-login` (and `dev/password-login`) | rate limit 10 a minute per route and address; same 401 for every failure after the same scrypt check (dummy hash when there is no password); 5 wrong passwords lock the account for 15 minutes, counted under a row lock; no bot check (the frontend form is unchanged); every attempt audited with IP                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Health                                                                         | no versions or internals                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## 6. HTTP hardening

helmet headers (CSP, HSTS, frame-ancestors), CORS limited to `APP_ORIGIN`, CSRF origin check on every
non-GET request, global rate limit (stricter on auth), Swagger disabled in production, `x-powered-by` off,
`trust proxy` set to the exact number of proxies.

**The visitor's IP** (`req.ip`: audit rows, rate limits, the Turnstile check). Behind the hosted frontend (browser →
Vercel → Cloudflare → Render → app) counting proxies is not enough: Vercel passes on an `X-Forwarded-For` the browser
sends, so with `TRUST_PROXY_HOPS=4` a made-up address was recorded as the visitor's (checked 2026-12-15). The frontend's
Vercel route (`proxy.ts`) reads the visitor's address where Vercel records it and sends it in `X-HRMS-Client-IP`, with
`X-HRMS-Proxy-Secret`; it replaces both on every request, so a visitor cannot send them. `X-Real-IP` is not used: on
the forwarded request it holds Vercel's own address (checked 2026-12-16). Only a request carrying
`FRONTEND_PROXY_SECRET` has its `X-HRMS-Client-IP` believed — `core/http/client-ip.ts`, first in the chain, which also
removes both headers so the secret is never logged. Any other request (the backend's own URL called
directly) falls back to `TRUST_PROXY_HOPS`, which must stay at a count no visitor can add to (3 on Render: Vercel's
address). Never raise it to reach the visitor through Vercel.

## 7. Audit and monitoring

- `audit_logs` is **append-only at the database level** (trigger rejects UPDATE/DELETE).
- Audited: sign-in/out/failures, every data change (field-level before/after), permission and role changes,
  exports, reveals of sensitive fields, views of salary/identity records.
- Alerts (Application Insights): spikes of 401/403 per user, bulk exports, permission changes, sign-ins from
  new countries (Entra), 5xx rate.

## 8. Infrastructure

Private networking for Postgres, Blob and Key Vault; App Service accepts traffic only from Front Door;
Managed Identity everywhere (no connection-string secrets); separate DB roles for the app (DML only) and for
migrations (DDL, CI only); secrets per environment; least-privilege Azure RBAC with MFA.

## 9. Development process

- CI: gitleaks (secrets), dependency audit, CodeQL/Semgrep, OpenAPI drift, route-guard test, architecture rules.
- Claude Code: `.claude/settings.json` denies reading `.env*` and key files and blocks destructive commands.
- Run `/security-check` on every PR touching auth, permissions, files, exports, public endpoints or sensitive fields.
- Each module doc has a **Threat model** section.
- External penetration test before go-live, then yearly.

## Checklist for a new endpoint

- [ ] Access decorator chosen deliberately; `@Public` justified in a comment
- [ ] Record-level rule enforced in the service and covered by a 403/404 test
- [ ] Repository query filters by scope
- [ ] DTO validates every field; no privilege-bearing fields
- [ ] Response class lists fields explicitly; sensitive fields masked
- [ ] Audit row in the same transaction; no plain sensitive values in it
- [ ] Rate limit considered (public, auth, export, upload)
