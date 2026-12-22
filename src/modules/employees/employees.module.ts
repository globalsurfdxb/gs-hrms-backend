import { Module } from '@nestjs/common';
import { AuthModule } from '../../core/auth/auth.module.js';
import { EmployeesController } from './api/employees.controller.js';
import { EmploymentController } from './api/employment.controller.js';
import { NewAccountsController } from './api/new-accounts.controller.js';
import { IdentityBankController } from './api/identity-bank.controller.js';
import { SalaryController } from './api/salary.controller.js';
import { ProfilesController } from './api/profiles.controller.js';
import { EmployeesService } from './application/employees.service.js';
import { EmploymentService } from './application/employment.service.js';
import { IdentityBankService } from './application/identity-bank.service.js';
import { NewAccountsService } from './application/new-accounts.service.js';
import { EmployeesOnboardingWriter } from './application/onboarding-writer.service.js';
import { SalaryService } from './application/salary.service.js';
import { ProfilesService } from './application/profiles.service.js';
import { EmployeesRepository } from './infrastructure/employees.repository.js';
import { EmploymentRepository } from './infrastructure/employment.repository.js';
import { IdentityBankRepository } from './infrastructure/identity-bank.repository.js';
import { NewAccountsRepository } from './infrastructure/new-accounts.repository.js';
import { OnboardingWriterRepository } from './infrastructure/onboarding-writer.repository.js';
import { SalaryRepository } from './infrastructure/salary.repository.js';
import { ProfilesRepository } from './infrastructure/profiles.repository.js';

@Module({
  // AuthModule: PasswordAccountsService, for the password a new account gets (POST /api/accounts).
  imports: [AuthModule],
  controllers: [
    EmployeesController,
    ProfilesController,
    EmploymentController,
    IdentityBankController,
    SalaryController,
    NewAccountsController,
  ],
  providers: [
    EmployeesService,
    EmployeesRepository,
    ProfilesService,
    ProfilesRepository,
    EmploymentService,
    EmploymentRepository,
    IdentityBankService,
    IdentityBankRepository,
    SalaryService,
    SalaryRepository,
    EmployeesOnboardingWriter,
    OnboardingWriterRepository,
    NewAccountsService,
    NewAccountsRepository,
  ],
  exports: [EmployeesService, EmployeesOnboardingWriter],
})
export class EmployeesModule {}
