import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.js';
import { JobsService } from '../../../core/jobs/jobs.service.js';
import { MailService } from '../../../core/mail/mail.service.js';
import { AppError } from '../../../shared/errors/app-error.js';
import { docsNotice, type DocsNoticeKind } from '../domain/document-notice.js';
import { mailHtml, mailText } from '../domain/mail-templates.js';
import { DocumentsRepository } from '../infrastructure/documents.repository.js';
import { MailTemplatesService } from './mail-templates.service.js';

/* D5 (step 5a-ii PR 3): when a candidate submits their pre-offer documents or declines, the job's recruiter (else its
   Talent Acquisition Manager) gets a short email. The HR panel shows the request's own dates (submitted / declined)
   and the audit trail records the action; this only tells someone to look.

   A background job (`hiring.docs.notice`), queued after the candidate's transaction — the candidate's request never
   waits for or fails on email. Internal, so not in the candidate mail log (MailMessage is the candidate's email).
   Nothing about the message is logged except the request id, the kind and the outcome. */

export const NOTICE_QUEUE = 'hiring.docs.notice';
const PERMANENT = new Set(['mail.not_configured', 'mail.no_recipient']);

interface NoticeJob {
  requestId: string;
  kind: DocsNoticeKind;
}

@Injectable()
export class DocumentsNoticeService implements OnModuleInit {
  private readonly log = new Logger(DocumentsNoticeService.name);

  constructor(
    private readonly documents: DocumentsRepository,
    private readonly jobs: JobsService,
    private readonly sender: MailService,
    private readonly templates: MailTemplatesService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit(): void {
    this.jobs.register<NoticeJob>(NOTICE_QUEUE, (d) => this.deliver(d), { retryLimit: 3 });
  }

  /** Called after the candidate's action committed. Never fails it. */
  async queue(requestId: string, kind: DocsNoticeKind): Promise<void> {
    try {
      await this.jobs.send<NoticeJob>(NOTICE_QUEUE, { requestId, kind });
    } catch (err) {
      this.log.error({ requestId, kind, error: (err as Error)?.name ?? 'Error' }, 'Documents notice not queued');
    }
  }

  async deliver({ requestId, kind }: NoticeJob): Promise<void> {
    const r = await this.documents.noticeFacts(requestId);
    const job = r?.application.job;
    const to = job?.recruiter ?? job?.taManager;
    if (!r || !job || !to) {
      this.log.warn({ requestId, kind }, 'Documents notice: nobody to tell');
      return;
    }
    const n = docsNotice(
      kind,
      {
        candidate: r.application.candidate,
        job: { code: job.code, title: job.requisition.title },
        to: { name: to.fullName, email: to.email },
        reasonGiven: r.declineReason !== null,
      },
      this.config.get('APP_ORIGIN', { infer: true }),
    );
    const from = await this.templates.senderSettings();
    try {
      await this.sender.send({
        from: { name: from.fromName, address: from.fromAddress },
        to: [{ name: to.fullName, address: to.email }],
        subject: n.subject,
        html: mailHtml(n.body, {}),
        text: mailText(n.body, {}),
        reference: `docs-notice:${requestId}`,
      });
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'mail.error';
      this.log.warn({ requestId, kind, code }, 'Documents notice not sent');
      if (!PERMANENT.has(code)) throw err;
      return;
    }
    this.log.log({ requestId, kind }, 'Documents notice sent');
  }
}
