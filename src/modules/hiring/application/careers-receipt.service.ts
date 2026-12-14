import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SYSTEM_ACTOR } from '../../../core/audit/audit.service.js';
import { JobsService } from '../../../core/jobs/jobs.service.js';
import { MailService } from '../../../core/mail/mail.service.js';
import type { Env } from '../../../config/env.js';
import { AppError } from '../../../shared/errors/app-error.js';
import { RECEIPTS_PER_EMAIL_PER_DAY } from '../domain/careers-apply.js';
import { mailHtml, mailText, renderMail } from '../domain/mail-templates.js';
import { mailValues } from '../domain/mail-values.js';
import {
  InboundApplicationsRepository,
  type ReceiptRecord,
} from '../infrastructure/inbound-applications.repository.js';
import { MailRepository } from '../infrastructure/mail.repository.js';
import { effective, MailTemplatesService } from './mail-templates.service.js';

/* Job distribution B2c (JOB_DISTRIBUTION_PLAN.md D8, BR-HIR-071): the confirmation email to someone who applied on the
   careers page — rule APPLICATION_RECEIVED, off unless HR turns it on (Automatic; never a draft, there is no candidate
   yet), no link, at most one a day per address.

   - The apply request only queues `hiring.careers.receipt` (keyed by the application), after the application is
     stored; nothing here can fail or slow the answer, which stays the same 202 for everyone.
   - The job re-reads the rule, then claims the application (`receipt_sent_at`) under the address's lock before
     handing the email to the mail server, and gives the claim back if sending fails — so it goes once.
   - Not kept in the candidate mail log (the person is not a candidate), and the body is never stored, logged or
     audited: the audit row has the ids only. A template field the confirmation cannot fill means it is not sent. */

export const RECEIPT_QUEUE = 'hiring.careers.receipt';
const RETRIES = 4;
const PERMANENT = new Set(['mail.not_configured', 'mail.no_recipient']);
const DAY_MS = 86_400_000;
/** Who signs when the job has no recruiter yet (handed to the TA Manager, BR-HIR-021). */
const NO_RECRUITER = 'Talent Acquisition team';

@Injectable()
export class CareersReceiptService implements OnModuleInit {
  private readonly log = new Logger(CareersReceiptService.name);

  constructor(
    private readonly inbound: InboundApplicationsRepository,
    private readonly mail: MailRepository,
    private readonly templates: MailTemplatesService,
    private readonly sender: MailService,
    private readonly jobs: JobsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit(): void {
    this.jobs.register<{ inboundId: string }>(RECEIPT_QUEUE, (d) => this.deliver(d.inboundId), {
      retryLimit: RETRIES,
    });
  }

  /** After an application was stored. Never throws: a problem is logged with the id only. */
  async request(inboundId: string): Promise<void> {
    try {
      if (!(await this.active())) return;
      await this.jobs.send(RECEIPT_QUEUE, { inboundId }, { key: inboundId });
    } catch (err) {
      this.log.warn({ inboundId, error: (err as Error)?.name ?? 'Error' }, 'Careers confirmation not queued');
    }
  }

  /** The job. Idempotent: nothing once sent, when the rule is off again, or when the address had one in 24 hours. A
      retryable failure is thrown (after giving the claim back) so the queue tries again. */
  async deliver(inboundId: string, now = new Date()): Promise<void> {
    const rule = await this.mail.rule('APPLICATION_RECEIVED');
    if (!rule || rule.mode !== 'AUTO' || !rule.templateId) return;
    const row = await this.inbound.receiptContext(inboundId);
    if (!row || row.receiptSentAt) return;
    const tpl = await this.mail.template(rule.templateId);
    if (!tpl) return;
    const settings = await this.templates.senderSettings();
    const r = renderMail(effective(tpl), this.values(row), settings.signature);
    if (r.missing.length || Object.keys(r.links).length) {
      this.log.warn({ inboundId, missing: r.missing }, 'Careers confirmation not sent: a field cannot be filled');
      return;
    }
    const since = new Date(now.getTime() - DAY_MS);
    if (!(await this.inbound.claimReceipt(inboundId, row.email, since, RECEIPTS_PER_EMAIL_PER_DAY))) return;
    try {
      await this.sender.send({
        from: { name: settings.fromName, address: settings.fromAddress },
        to: [{ name: row.name, address: row.email }],
        cc: [],
        bcc: [],
        subject: r.subject,
        html: mailHtml(r.body, {}),
        text: mailText(r.body, {}),
        reference: `careers-receipt-${inboundId}`,
      });
    } catch (err) {
      await this.inbound.releaseReceipt(inboundId);
      const code = err instanceof AppError ? err.code : 'mail.error';
      this.log.warn({ inboundId, code }, 'Careers confirmation not sent');
      if (PERMANENT.has(code)) return;
      throw err;
    }
    await this.inbound.recordReceipt(inboundId, row.job.code, SYSTEM_ACTOR);
  }

  private async active(): Promise<boolean> {
    const rule = await this.mail.rule('APPLICATION_RECEIVED');
    return !!rule && rule.mode === 'AUTO' && !!rule.templateId;
  }

  private values(row: ReceiptRecord) {
    const r = row.job.requisition;
    const v = mailValues({
      candidate: { name: row.name },
      job: {
        title: r.title,
        department: r.department.name,
        city: r.location.city,
        country: r.location.name,
        company: r.company.name,
        recruiter: row.job.recruiter?.fullName ?? NO_RECRUITER,
      },
      interview: null,
      offer: null,
    });
    v['portal.link'] = `${this.config.get('APP_ORIGIN', { infer: true }).replace(/\/+$/, '')}/careers/${row.job.code}`;
    return v;
  }
}
