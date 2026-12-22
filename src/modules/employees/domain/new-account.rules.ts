/* A sign-in account an admin makes for someone directly (POST /api/accounts; spec docs/modules/employees.md,
   BR-EMP-012) — until Microsoft sign-in, for people who need access now rather than through onboarding. Pure — no Nest,
   no Prisma. Who may give which role and password is checked in core (BR-AUTH-004); this checks the record itself. */
import { checkPlacement, type Placement, type PlacementFacts } from './employment.rules.js';
import type { ProfileProblem } from './profile.rules.js';

export interface NewAccount {
  fullName: string;
  /** Lower-cased. */
  email: string;
  roleId: string;
  locationId: string;
  companyId: string;
  departmentId: string | null;
  designationId: string | null;
  reportingManagerId: string | null;
}

export interface NewAccountFacts extends PlacementFacts {
  roleExists: boolean;
  /** The demo accounts' email domain: their sign-in is the shared demo password, so a new account never uses it. */
  demoDomain: string;
}

/** BR-EMP-012: name required; a real work email (not the demo domain); the role exists; the placement follows the same
    rules as an employment edit (BR-EMP-002, BR-EMP-003), all of it checked as new. */
export function checkNewAccount(a: NewAccount, facts: NewAccountFacts): ProfileProblem[] {
  const out: ProfileProblem[] = [];
  if (!a.fullName.trim()) out.push({ field: 'fullName', message: 'Full name is required' });
  if (a.email.endsWith(`@${facts.demoDomain}`)) {
    out.push({
      field: 'email',
      message: `Use the person’s work email — @${facts.demoDomain} is for the demo accounts`,
    });
  }
  if (!facts.roleExists) out.push({ field: 'roleId', message: 'Role does not exist' });
  // A new person has no id yet: the empty id is never anyone's manager or in anyone's reporting line.
  const placement: Placement = { employeeId: '', ...a };
  out.push(...checkPlacement(placement, facts, { organisation: true, companyChanged: true, manager: true }));
  return out;
}
