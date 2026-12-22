import type { Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';

/** BR-ONB-011: the next free GS-NNN from the sequence `employee_code_seq`, inside the caller's transaction. Used by
    onboarding and by new accounts (POST /api/accounts). A code already taken (created by hand or by the seed after the
    sequence started) moves the sequence past the highest code and takes the next one. */
export async function nextEmployeeCode(tx: Prisma.TransactionClient): Promise<string> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('employee_code_seq') AS n`;
    const code = `GS-${String(n).padStart(3, '0')}`;
    if (!(await tx.employee.findUnique({ where: { employeeCode: code }, select: { id: true } }))) return code;
    await tx.$queryRaw`
      SELECT setval('employee_code_seq', (
        SELECT max(substring(employee_code FROM 4)::int) FROM employees WHERE employee_code ~ '^GS-[0-9]{1,5}$'
      ))`;
  }
  throw conflict('employee.code_unavailable', 'No free employee code. Try again.');
}
