import { Module } from '@nestjs/common';
import { FilesModule } from '../../core/files/files.module.js';
import { EmployeesModule } from '../employees/employees.public.js';
import { HiringModule } from '../hiring/hiring.public.js';
import { OrgModule } from '../org/org.public.js';
import { OnboardingDocumentsController } from './api/onboarding-documents.controller.js';
import { OnboardingController } from './api/onboarding.controller.js';
import { OnboardingDocumentsService } from './application/onboarding-documents.service.js';
import { OnboardingService } from './application/onboarding.service.js';
import { OnboardingRepository } from './infrastructure/onboarding.repository.js';

@Module({
  imports: [OrgModule, HiringModule, EmployeesModule, FilesModule],
  controllers: [OnboardingController, OnboardingDocumentsController],
  providers: [OnboardingService, OnboardingDocumentsService, OnboardingRepository],
})
export class OnboardingModule {}
