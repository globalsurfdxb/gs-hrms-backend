import type { EmploymentStatus } from '../../generated/prisma/client.js';

/** Employment statuses that may use GS HRMS. A joiner (ONBOARDING) signs in only once a second person has approved
    their onboarding (security check of O1b, M2); an offboarded employee (INACTIVE) loses access at once. Someone
    serving notice (OFFBOARDING) still signs in. */
export const SIGN_IN_STATUSES = ['ACTIVE', 'OFFBOARDING'] as const satisfies readonly EmploymentStatus[];

export const maySignIn = (status: EmploymentStatus): boolean =>
  (SIGN_IN_STATUSES as readonly EmploymentStatus[]).includes(status);
