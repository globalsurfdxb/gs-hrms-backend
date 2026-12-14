import { Module } from '@nestjs/common';
import { FilesModule } from '../../core/files/files.module.js';
import { OrgModule } from '../org/org.public.js';
import { ApplicationsController } from './api/applications.controller.js';
import { CandidateFeedbackFormsController } from './api/candidate-feedback-forms.controller.js';
import { CandidateFeedbackLinkController } from './api/candidate-feedback-link.controller.js';
import { CareersController } from './api/careers.controller.js';
import { CareersApplyController } from './api/careers-apply.controller.js';
import { InboundApplicationsController } from './api/inbound-applications.controller.js';
import { JobPostingsController } from './api/job-postings.controller.js';
import { JobPostingsService } from './application/job-postings.service.js';
import { JobPostingsRepository } from './infrastructure/job-postings.repository.js';
import { InboundApplicationsService } from './application/inbound-applications.service.js';
import { CareersApplyGuard } from './api/careers-apply.guard.js';
import { CareersApplyService } from './application/careers-apply.service.js';
import { CareersReceiptService } from './application/careers-receipt.service.js';
import { CareersRetentionService } from './application/careers-retention.service.js';
import { InboundApplicationsRepository } from './infrastructure/inbound-applications.repository.js';
import { CandidateFeedbackRequestsController } from './api/candidate-feedback-requests.controller.js';
import { CandidateFeedbackResultsController } from './api/candidate-feedback-results.controller.js';
import { CandidateFeedbackResultsService } from './application/candidate-feedback-results.service.js';
import { CandidateFeedbackLinkService } from './application/candidate-feedback-link.service.js';
import { CareersService } from './application/careers.service.js';
import { CareersRepository } from './infrastructure/careers.repository.js';
import { CandidateFeedbackRequestsService } from './application/candidate-feedback-requests.service.js';
import { CandidateFeedbackRequestsRepository } from './infrastructure/candidate-feedback-requests.repository.js';
import { CandidateFeedbackFormsService } from './application/candidate-feedback-forms.service.js';
import { CandidateFeedbackFormsRepository } from './infrastructure/candidate-feedback-forms.repository.js';
import { CandidatesController } from './api/candidates.controller.js';
import { DocumentsLinkController } from './api/documents-link.controller.js';
import { DocumentsController } from './api/documents.controller.js';
import { HiringReportsController } from './api/hiring-reports.controller.js';
import { InterviewsController } from './api/interviews.controller.js';
import { JobsController } from './api/jobs.controller.js';
import { LettersController } from './api/letters.controller.js';
import { MailSettingsController } from './api/mail-settings.controller.js';
import { MailController } from './api/mail.controller.js';
import { MyHiringController } from './api/my-hiring.controller.js';
import { OfferLinkController } from './api/offer-link.controller.js';
import { OffersController } from './api/offers.controller.js';
import { RequisitionsController } from './api/requisitions.controller.js';
import { ApplicationsService } from './application/applications.service.js';
import { CandidatesService } from './application/candidates.service.js';
import { DocumentsLinkService } from './application/documents-link.service.js';
import { DocumentsNoticeService } from './application/documents-notice.service.js';
import { CandidateRetentionService } from './application/candidate-retention.service.js';
import { DocumentsRetentionService } from './application/documents-retention.service.js';
import { DocumentsService } from './application/documents.service.js';
import { HiringExpiryService } from './application/hiring-expiry.service.js';
import { HiringHandoffService } from './application/hiring-handoff.service.js';
import { HiringReportsService } from './application/hiring-reports.service.js';
import { InterviewsService } from './application/interviews.service.js';
import { JobsService } from './application/jobs.service.js';
import { LettersService } from './application/letters.service.js';
import { MailOutboxService } from './application/mail-outbox.service.js';
import { MailTemplatesService } from './application/mail-templates.service.js';
import { OfferLinkService } from './application/offer-link.service.js';
import { OffersService } from './application/offers.service.js';
import { RequisitionsService } from './application/requisitions.service.js';
import { ApplicationsRepository } from './infrastructure/applications.repository.js';
import { CandidatesRepository } from './infrastructure/candidates.repository.js';
import { CandidateRetentionRepository } from './infrastructure/candidate-retention.repository.js';
import { DocumentsRepository } from './infrastructure/documents.repository.js';
import { HandoffRepository } from './infrastructure/handoff.repository.js';
import { HiringReportsRepository } from './infrastructure/hiring-reports.repository.js';
import { InterviewsRepository } from './infrastructure/interviews.repository.js';
import { JobsRepository } from './infrastructure/jobs.repository.js';
import { LetterFileConverter } from './infrastructure/letter-file.converter.js';
import { LettersRepository } from './infrastructure/letters.repository.js';
import { MailRepository } from './infrastructure/mail.repository.js';
import { OffersRepository } from './infrastructure/offers.repository.js';
import { RequisitionsRepository } from './infrastructure/requisitions.repository.js';

// Built step by step — see docs/modules/hiring.md §11. Step 1: requisitions. Step 2: jobs. Step 3: candidates and pipeline. Step 4: interviews. Step 5a-i: pre-offer documents (request, waive, reopen). Step 5a-ii: the candidate's documents link and files. Step 5: offers. Step 6a: letter templates, settings, PDF. Step 6b: the candidate’s offer link and e-signature. Step 8b: candidate email (templates, stage rules, settings, outbox, log). Step 9a: dashboard and reports. Q28: candidate interview feedback (forms, job setting, requests and the candidate’s link).
@Module({
  imports: [OrgModule, FilesModule],
  controllers: [
    RequisitionsController,
    JobsController,
    CandidatesController,
    ApplicationsController,
    InterviewsController,
    MyHiringController,
    DocumentsController,
    DocumentsLinkController,
    OffersController,
    OfferLinkController,
    LettersController,
    MailSettingsController,
    MailController,
    HiringReportsController,
    CandidateFeedbackFormsController,
    CandidateFeedbackRequestsController,
    CandidateFeedbackLinkController,
    CareersController,
    CareersApplyController,
    InboundApplicationsController,
    JobPostingsController,
    CandidateFeedbackResultsController,
  ],
  providers: [
    RequisitionsService,
    RequisitionsRepository,
    JobsService,
    JobsRepository,
    CareersRepository,
    InboundApplicationsRepository,
    JobPostingsRepository,
    CandidatesService,
    CandidatesRepository,
    ApplicationsService,
    ApplicationsRepository,
    CandidateFeedbackFormsService,
    CandidateFeedbackFormsRepository,
    CandidateFeedbackRequestsService,
    CandidateFeedbackLinkService,
    CareersService,
    CareersApplyService,
    CareersReceiptService,
    CareersRetentionService,
    InboundApplicationsService,
    JobPostingsService,
    CareersApplyGuard,
    CandidateFeedbackResultsService,
    CandidateFeedbackRequestsRepository,
    InterviewsService,
    InterviewsRepository,
    DocumentsService,
    DocumentsLinkService,
    DocumentsNoticeService,
    DocumentsRetentionService,
    CandidateRetentionService,
    CandidateRetentionRepository,
    DocumentsRepository,
    OffersService,
    OfferLinkService,
    OffersRepository,
    LettersService,
    LettersRepository,
    LetterFileConverter,
    MailTemplatesService,
    MailOutboxService,
    HiringExpiryService,
    MailRepository,
    HiringReportsService,
    HiringReportsRepository,
    HiringHandoffService,
    HandoffRepository,
  ],
  exports: [HiringHandoffService],
})
export class HiringModule {}
