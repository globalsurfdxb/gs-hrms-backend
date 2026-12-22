# Employees module

Spec: docs/modules/employees.md — read it first. Frontend sources: `components/directory/DirectoryView.tsx`,
`app/directory/**`, `app/team/directory`, `lib/guard.ts` (who may open a record), `lib/employeeStore.ts`.

## Rules specific to this module

- Record-level access: every query takes the caller's `EmployeeScope` (`core/iam/data-scope.ts`) and filters in
  `where` via `infrastructure/employee-scope.where.ts` — ALL (Directory → View), TEAM (Team → Directory: self +
  direct reports), SELF. Out of scope is a 404, never a 403.
- Onboarding writes employees only through `EmployeesOnboardingWriter` (employees.public, O1b): `problems`
  (`domain/new-employee.rules.ts` — the same list, phone, email, identity/bank, salary and placement rules as the
  pages), `create` (status ONBOARDING, role Employee, code from sequence `employee_code_seq`, BR-ONB-011),
  `replace` (resubmit) and `activate` (approval). All take the caller's transaction and write their own audit.
- New sign-in accounts (`POST /api/accounts`, BR-EMP-012, until Microsoft sign-in): `NewAccountsService` creates an
  ACTIVE employee with the chosen role and asks core's `PasswordAccountsService` (AuthModule) for the password check,
  the BR-AUTH-004 role check and the write — inside the same transaction.
- Business rule ids: BR-EMP-001 … (keep code comments and tests in sync).

## Do not

- Return profile, identity, bank or salary fields from the directory response; they get their own response
  classes and access levels.
- Decide access by role name — always by permission, so custom roles follow their grants.
