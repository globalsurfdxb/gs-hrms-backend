import { Module } from '@nestjs/common';
import { EmployeesModule } from '../employees/employees.public.js';
import { HiringModule } from '../hiring/hiring.public.js';
import { OrgModule } from '../org/org.public.js';
import { OnboardingController } from './api/onboarding.controller.js';
import { OnboardingService } from './application/onboarding.service.js';
import { OnboardingRepository } from './infrastructure/onboarding.repository.js';

@Module({
  imports: [OrgModule, HiringModule, EmployeesModule],
  controllers: [OnboardingController],
  providers: [OnboardingService, OnboardingRepository],
})
export class OnboardingModule {}
