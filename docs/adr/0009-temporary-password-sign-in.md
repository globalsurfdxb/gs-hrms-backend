# 0009. Temporary password sign-in until Microsoft sign-in

- Status: Accepted
- Date: 2026-12-22

## Context

[ADR-0003](0003-entra-sso-server-sessions.md) chose Microsoft Entra sign-in with no stored passwords. Entra is set
up only at the Azure move. Until then the live system has only the seeded demo accounts (`…@hrms.local`) with one
shared password, and the first real users (the HR team and a few others) need their own accounts now. There is no
sign-up screen and the frontend should not change.

## Decision

Until Entra sign-in is live, an admin can give an employee their own password:

- New table `password_credentials` (one row per employee). Passwords are hashed with Node's built-in scrypt
  (N=2^15, r=8, p=3, 16-byte salt), stored as `scrypt$logN$r$p$salt$hash` so the cost can be raised later.
- The existing email + password form signs these people in (`POST /api/auth/password-login`, and the old path
  `/api/auth/dev/password-login` the frontend calls). Session method `PASSWORD`.
- Admin routes `GET /api/accounts`, `POST|DELETE /api/accounts/:employeeCode/password` (Roles & Permissions). A
  password the admin leaves out is generated and returned once. There is no self-service change or reset.
- Rules BR-AUTH-001…004 (docs/modules/platform.md): 12–128 characters and not the email; same 401 for every
  failure, with a dummy hash check so timing reveals nothing; 5 wrong passwords lock for 15 minutes; you manage
  only someone whose role does not exceed yours, and only a Super Admin manages a Super Admin or HR account.
- `AUTH_DEMO_ACCOUNTS=false` turns the shared demo password off (and empties the demo list) once real accounts
  exist.

## Consequences

- We now store password hashes, which ADR-0003 avoided. No MFA, no self-service reset, and passwords travel from
  admin to user outside the system — acceptable for a handful of internal users for a short time, not as the
  long-term model.
- Anyone can lock an account for 15 minutes by guessing wrong 5 times (with the rate limit of 10 a minute per
  address). An admin can clear it by setting a new password.
- At the Entra move: people keep their employee record and email, so their first Microsoft sign-in links to it as
  before. Then delete the passwords (`DELETE /api/accounts/:code/password`), and remove this sign-in path and table
  in a later release.
