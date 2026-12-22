import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { DEMO_EMAIL_DOMAIN } from '../../../core/auth/identity.repository.js';
import { PasswordAccountsService } from '../../../core/auth/password/password-accounts.service.js';
import { AppError, conflict } from '../../../shared/errors/app-error.js';
import { dateOfDay, todayIn } from '../../../shared/time/calendar-day.js';
import type { CreateAccountDto } from '../api/dto/create-account.dto.js';
import { CreatedAccountResponse } from '../api/dto/created-account.response.js';
import { checkNewAccount, type NewAccount } from '../domain/new-account.rules.js';
import { EmploymentRepository } from '../infrastructure/employment.repository.js';
import { NewAccountsRepository } from '../infrastructure/new-accounts.repository.js';

/* POST /api/accounts (BR-EMP-012, BR-AUTH-004): an admin makes someone an account they sign in to with a password,
   until Microsoft sign-in. The employee is ACTIVE at once (no onboarding approval) with the chosen role, so the caller
   must be allowed to give that role and password; everything is checked before anything is written, and the employee
   and the password commit together. */
@Injectable()
export class NewAccountsService {
  constructor(
    private readonly repo: NewAccountsRepository,
    private readonly employment: EmploymentRepository,
    private readonly passwords: PasswordAccountsService,
  ) {}

  async create(dto: CreateAccountDto, user: AuthUser): Promise<CreatedAccountResponse> {
    const account: NewAccount = {
      fullName: dto.fullName.trim(),
      email: dto.email.trim().toLowerCase(),
      roleId: dto.roleId,
      locationId: dto.locationId,
      companyId: dto.companyId,
      departmentId: dto.departmentId ?? null,
      designationId: dto.designationId ?? null,
      reportingManagerId: dto.reportingManagerId ?? null,
    };
    const [role, facts] = await Promise.all([this.repo.role(account.roleId), this.employment.lookup(account)]);
    if (role) {
      this.passwords.assertMayCreateAccount(user, {
        name: role.name,
        system: role.system,
        keys: role.permissions.map((p) => p.key),
      });
    }
    const problems = checkNewAccount(account, { ...facts, roleExists: !!role, demoDomain: DEMO_EMAIL_DOMAIN });
    if (problems.length || !role) {
      throw new AppError('request.invalid', 'The account details have invalid values', 400, {
        fields: problems.map((p) => p.message),
        problems,
      });
    }
    if (await this.repo.emailTaken(account.email)) {
      throw conflict('employee.email_taken', 'Another employee already has this work email');
    }
    const password = await this.passwords.newAccountPassword(dto.password, account.email);

    const actor = actorOf(user);
    const created = await this.repo.create(
      {
        ...account,
        employmentType: dto.employmentType ?? 'PERMANENT',
        // The location exists (checked above), so it has a time zone.
        dateOfJoining: dateOfDay(dto.dateOfJoining ?? todayIn(facts.names.timezone!)),
      },
      role.name,
      actor,
      (tx, employeeId) => this.passwords.saveNewAccountPassword(tx, employeeId, password.hash, actor),
    );
    return CreatedAccountResponse.from({ ...created, role: role.name }, password.generated);
  }
}
