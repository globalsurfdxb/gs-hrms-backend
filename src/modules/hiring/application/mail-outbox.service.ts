import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { actorOf, type AuditActor } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { JobsService as BackgroundJobs } from '../../../core/jobs/jobs.service.js';
import { MailService } from '../../../core/mail/mail.service.js';
import { FieldCipher } from '../../../shared/crypto/field-cipher.js';
import { AppError, conflict, notFound } from '../../../shared/errors/app-error.js';
import { dayOf } from '../../../shared/time/calendar-day.js';
import type { ComposeMailDto, ListMailQuery, SendDraftDto, SkipDraftDto } from '../api/dto/mail.dto.js';
import type { MailMessageListResponse, MailMessageResponse, StageMailResponse } from '../api/dto/mail.response.js';
import { person } from '../api/dto/common.response.js';
import {
  mailHtml,
  mailText,
  renderMail,
  retentionCutoff,
  unfilledFields,
  unknownFields,
  type RuleKey,
} from '../domain/mail-templates.js';
import { assertNotRemoved } from '../domain/candidate-retention.js';
import { linkLastDay } from '../domain/document-link.js';
import { mailValues, type MailContextData } from '../domain/mail-values.js';
import { MailRepository, type MailMessageRecord } from '../infrastructure/mail.repository.js';
import { hasFullHiringAccess, hiringScopeOf } from './hiring-access.js';
import { effective, MailTemplatesService } from './mail-templates.service.js';

/* Candidate email: compose, the outbox ("waiting to send", M1), the log (M2) and delivery (hiring step 8b,
   BR-HIR-039…042). No HTTP and no Prisma.

   - The server fills every email from a template or from HR's text — it never sends text the browser filled in.
   - Delivery is a background job per message (`hiring.mail.send`, keyed by the message id, so it is sent once);
     the request only queues it. Private links are kept encrypted on the message until it has left.
   - Who: the full log needs full hiring access (M2). One message, a candidate's emails, the outbox, compose, send and
     skip: full hiring access, or the job's recruiter / hiring manager for that job's applications (BR-HIR-022);
     interviewers never. Anything else is a 404. */

export const SEND_QUEUE = 'hiring.mail.send';
export const RETENTION_QUEUE = 'hiring.mail.retention';
/** Attempts after the first before a message is FAILED (with backoff: about 30 s, 1, 2 and 4 minutes). */
const RETRIES = 4;
/** Waiting emails (DRAFT / FAILED) an event makes wrong: they carry a link that no longer works, or the news is old.
    A new documents link kills the earlier documents emails; the verified email also ends the earlier ones. */
const SUPERSEDES: Partial<Record<RuleKey, RuleKey[]>> = {
  OFFER_SENT: ['OFFER_SENT'],
  DOCS_REQUESTED: ['DOCS_REQUESTED', 'DOCS_NEEDS_CHANGES'],
  DOCS_NEEDS_CHANGES: ['DOCS_REQUESTED', 'DOCS_NEEDS_CHANGES'],
  DOCS_VERIFIED: ['DOCS_REQUESTED', 'DOCS_NEEDS_CHANGES', 'DOCS_VERIFIED'],
  // Per feedback request (`feedbackRequestId`), never the application's other interviews.
  FEEDBACK_REQUESTED: ['FEEDBACK_REQUESTED', 'FEEDBACK_REMINDER'],
  FEEDBACK_REMINDER: ['FEEDBACK_REMINDER'],
};
/** Candidate feedback emails (Q28 B4): the request carries the link, the reminder points to it. */
const FEEDBACK_KEYS: RuleKey[] = ['FEEDBACK_REQUESTED', 'FEEDBACK_REMINDER'];
/** Documents emails that carry the documents link. */
const DOCS_LINK_KEYS: RuleKey[] = ['DOCS_REQUESTED', 'DOCS_NEEDS_CHANGES'];
/** The built-in the joining form email is made from (onboarding O2 B2) — HR may edit its text, never delete it. */
const JOINING_TEMPLATE = 'tpl-joining';
/** Errors no retry can fix. */
const PERMANENT = new Set(['mail.not_configured', 'mail.no_recipient']);

/** What an event (8c) asks for: one email for one application, from the rule for that event. */
export interface RuleMailRequest {
  key: RuleKey;
  applicationId: string;
  /** Who caused it; the system for unattended events. */
  actor: AuditActor;
  /** The interview the event is about (otherwise the next scheduled one is used). */
  interview?: MailContextData['interview'];
  /** Private links the event issued (the offer link when an offer is sent). */
  links?: MailContextData['links'];
  /** A candidate feedback email (Q28 B4): its request and that link's last day (location calendar). */
  feedback?: { requestId: string; linkLastDay: string };
}

/** Onboarding O2 B2 (BR-ONB-024): the joining form email for the application an accepted offer belongs to. */
export interface JoiningMailRequest {
  applicationId: string;
  actor: AuditActor;
  /** The new link — sealed on the message, masked as `[joining form link]` in its text. */
  link: string;
  /** Complete by (location calendar day) and what to have ready, from onboarding. */
  dueDate: string;
  documents: string;
}

@Injectable()
export class MailOutboxService implements OnModuleInit {
  private readonly log = new Logger(MailOutboxService.name);

  constructor(
    private readonly mail: MailRepository,
    private readonly templates: MailTemplatesService,
    private readonly sender: MailService,
    private readonly jobs: BackgroundJobs,
    private readonly cipher: FieldCipher,
  ) {}

  onModuleInit(): void {
    this.jobs.register<{ messageId: string }>(SEND_QUEUE, (d) => this.deliver(d.messageId), { retryLimit: RETRIES });
    this.jobs.register(RETENTION_QUEUE, () => this.purge().then(() => undefined), { retryLimit: 2 });
    this.jobs.scheduleDaily(RETENTION_QUEUE, '30 2 * * *');
  }

  /* ---------------------------------------------------------------- reads */

  /** M2: the whole mail log — full hiring access only. */
  async list(q: ListMailQuery, user: AuthUser): Promise<MailMessageListResponse> {
    if (!hasFullHiringAccess(user)) {
      throw new AppError(
        'hiring.full_access_required',
        'Only HR or the Talent Acquisition team can see the mail log',
        403,
      );
    }
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 50;
    const { items, total } = await this.mail.messages(
      { q: q.q, status: q.status ? [q.status] : undefined, trigger: q.trigger, candidateId: q.candidateId },
      page,
      pageSize,
    );
    return { items: items.map(messageResponse), total, page, pageSize };
  }

  async message(id: string, user: AuthUser): Promise<MailMessageResponse> {
    const m = await this.mail.message(id, hiringScopeOf(user));
    if (!m) throw notFound('mail');
    return messageResponse(m);
  }

  /** The candidate profile's Emails card: messages of applications the caller works on. */
  async forCandidate(candidateId: string, user: AuthUser): Promise<MailMessageResponse[]> {
    const scope = hiringScopeOf(user);
    if (!(await this.mail.candidate(candidateId, scope))) throw notFound('candidate');
    return (await this.mail.forCandidate(candidateId, scope)).map(messageResponse);
  }

  /** M1: drafts waiting for a decision, and emails that failed, oldest first; total says when not all are shown. */
  async outbox(user: AuthUser): Promise<{ items: MailMessageResponse[]; total: number }> {
    const { items, total } = await this.mail.outbox(hiringScopeOf(user));
    return { items: items.map(messageResponse), total };
  }

  /* ---------------------------------------------------------------- compose (manual) */

  /** BR-HIR-039: an email HR writes on the profile. Its {{fields}} are filled by the server; any it cannot fill is a
      400 (the frontend blocks Send the same way). Sent at once (queued). */
  async compose(candidateId: string, dto: ComposeMailDto, user: AuthUser): Promise<MailMessageResponse> {
    const scope = hiringScopeOf(user);
    const candidate = await this.mail.candidate(candidateId, scope);
    if (!candidate) throw notFound('candidate');
    assertNotRemoved(candidate.removedAt); // Q10: no address any more
    const own = candidate.applications.map((a) => a.id);
    let applicationId = dto.applicationId ?? null;
    if (applicationId && !own.includes(applicationId)) {
      throw new AppError('mail.invalid_application', 'Choose one of this candidate’s applications');
    }
    if (!applicationId && own.length > 1) {
      throw new AppError('mail.application_required', 'Choose which application this email is about');
    }
    applicationId ??= own[0] ?? null;

    const unknown = unknownFields(`${dto.subject}\n${dto.body}`);
    if (unknown.length) throw missingError('mail.unknown_fields', unknown);
    const template = dto.templateId ? await this.mailTemplate(dto.templateId) : null;
    const values = (applicationId ? await this.values(applicationId) : null) ?? {
      'candidate.firstName': first(candidate.name),
      'candidate.fullName': candidate.name.trim(),
    };
    const r = renderMail({ subject: dto.subject, body: dto.body }, values);
    if (r.missing.length) throw missingError('mail.missing_fields', r.missing);
    if (Object.keys(r.links).length && (dto.cc?.length || dto.bcc?.length)) throw privateLinkCopies();

    const settings = await this.templates.senderSettings();
    const saved = await this.mail.createMessage(
      {
        candidateId,
        applicationId,
        templateId: template?.id ?? null,
        templateName: template?.name ?? null,
        trigger: 'MANUAL',
        status: 'QUEUED',
        fromName: settings.fromName,
        fromAddress: settings.fromAddress,
        toName: candidate.name,
        toAddress: candidate.email,
        cc: dto.cc ?? [],
        bcc: dto.bcc ?? [],
        subject: r.subject,
        body: r.body,
        missing: [],
        linksCipher: this.sealLinks(r.links),
      },
      actorOf(user),
    );
    await this.queue(saved.id);
    return messageResponse((await this.mail.message(saved.id, scope)) ?? saved);
  }

  /* ---------------------------------------------------------------- from a stage rule (used by 8c) */

  /** BR-HIR-040: the email an event's rule asks for. OFF (or no template) → nothing. ASK → a DRAFT for HR. AUTO →
      queued at once, unless a field could not be filled: then it waits as a DRAFT too, rather than being dropped
      silently or sent with {{…}} in it (the frontend dropped it). Each candidate of a bulk action is checked on its own. */
  async fromRule(req: RuleMailRequest): Promise<MailMessageRecord | null> {
    // The careers page confirmation is sent by CareersReceiptService, to someone who is not a candidate (B2c).
    if (req.key === 'APPLICATION_RECEIVED') return null;
    const rule = await this.mail.rule(req.key);
    if (!rule || rule.mode === 'OFF' || !rule.templateId) return null;
    const row = await this.mail.template(rule.templateId);
    const ctx = await this.mail.context(req.applicationId);
    if (!row || !ctx) return null;
    const t = effective(row);
    const settings = await this.templates.senderSettings();
    const r = renderMail(t, mailValues(contextData(ctx, req)), settings.signature);
    const status = rule.mode === 'AUTO' && r.missing.length === 0 ? 'QUEUED' : 'DRAFT';
    const saved = await this.mail.createMessage(
      {
        candidateId: ctx.candidate.id,
        applicationId: ctx.id,
        templateId: t.id,
        templateName: t.name,
        trigger: req.key,
        status,
        fromName: settings.fromName,
        fromAddress: settings.fromAddress,
        toName: ctx.candidate.name,
        toAddress: ctx.candidate.email,
        cc: [],
        bcc: [],
        subject: r.subject,
        body: r.body,
        missing: r.missing,
        linksCipher: this.sealLinks(r.links),
        candidateFeedbackRequestId: req.feedback?.requestId ?? null,
      },
      req.actor,
    );
    if (status === 'QUEUED') await this.queue(saved.id);
    return saved;
  }

  /** 8c: called by a hiring action **after its transaction has committed**. Never fails the action: a problem making
      the email is logged and the action's response simply has no email. Returns what the screen needs to offer
      Send / Edit / Skip at once (M1). */
  async forEvent(req: RuleMailRequest): Promise<StageMailResponse | null> {
    try {
      // A feedback email belongs to one request: without it, superseding would reach the application's other rounds.
      if (FEEDBACK_KEYS.includes(req.key) && !req.feedback) throw new Error('A feedback email needs its request');
      const stale = SUPERSEDES[req.key];
      if (stale) await this.mail.supersede(req.applicationId, stale, req.actor, req.feedback?.requestId);
      const m = await this.fromRule(req);
      if (!m) return null;
      // A queued email may already be sent (inline jobs) — report what it is now.
      const now = (await this.mail.message(m.id, { all: true, employeeId: '' })) ?? m;
      return { id: now.id, key: req.key, status: now.status, missing: now.missing };
    } catch (err) {
      this.log.error(
        { ...errorInfo(err), key: req.key, applicationId: req.applicationId },
        'Stage email could not be made',
      );
      return null;
    }
  }

  /** Onboarding O2 B2 (BR-ONB-024): HR asked for the joining form email while making a new link. Not a stage rule:
      always a DRAFT from "Joining form" (`tpl-joining`, as HR last edited it) for HR to send, edit or skip, to the
      candidate's address alone (a private link — no copies). A waiting one with the old link is skipped first. Called
      after the link's transaction; never fails it — null when the email could not be made. */
  async joiningForm(req: JoiningMailRequest): Promise<StageMailResponse | null> {
    try {
      await this.mail.supersede(req.applicationId, ['JOINING_FORM'], req.actor);
      const row = await this.mail.template(JOINING_TEMPLATE);
      const ctx = await this.mail.context(req.applicationId);
      // An accepted offer's candidate is never removed (Q10 removes only ended applications' candidates).
      if (!row || !ctx) return null;
      const t = effective(row);
      const settings = await this.templates.senderSettings();
      const data = { ...contextData(ctx, { links: { onboarding: req.link } }), onboarding: req };
      const r = renderMail(t, mailValues(data), settings.signature);
      const saved = await this.mail.createMessage(
        {
          candidateId: ctx.candidate.id,
          applicationId: ctx.id,
          templateId: t.id,
          templateName: t.name,
          trigger: 'JOINING_FORM',
          status: 'DRAFT',
          fromName: settings.fromName,
          fromAddress: settings.fromAddress,
          toName: ctx.candidate.name,
          toAddress: ctx.candidate.email,
          cc: [],
          bcc: [],
          subject: r.subject,
          body: r.body,
          missing: r.missing,
          linksCipher: this.sealLinks(r.links),
        },
        req.actor,
      );
      return { id: saved.id, key: 'JOINING_FORM', status: saved.status, missing: saved.missing };
    } catch (err) {
      this.log.error({ ...errorInfo(err), applicationId: req.applicationId }, 'Joining form email could not be made');
      return null;
    }
  }

  /** The joining form link stopped working (stopped, case discarded or submitted, acceptance withdrawn): a joining
      email still waiting would carry a dead link. Called after the action's transaction; never fails it. */
  async joiningLinkClosed(applicationId: string, actor: AuditActor): Promise<void> {
    try {
      await this.mail.supersede(applicationId, ['JOINING_FORM'], actor);
    } catch (err) {
      this.log.error({ ...errorInfo(err), applicationId }, 'Waiting joining form emails could not be skipped');
    }
  }

  /** Whether a rule makes emails at all (ASK or AUTO with a template) — the reminder job does nothing while it is off. */
  async ruleActive(key: RuleKey): Promise<boolean> {
    const rule = await this.mail.rule(key);
    return !!rule && rule.mode !== 'OFF' && !!rule.templateId;
  }

  /** The offer link was withdrawn: offer emails still waiting would carry a dead link. */
  async offerLinkWithdrawn(applicationId: string, actor: AuditActor): Promise<void> {
    try {
      await this.mail.supersede(applicationId, ['OFFER_SENT'], actor);
    } catch (err) {
      this.log.error({ ...errorInfo(err), applicationId }, 'Waiting offer emails could not be skipped');
    }
  }

  /** The documents link stopped working (waived, declined): documents emails still waiting would carry a dead link.
      Called after the action's transaction; never fails it. */
  async docsLinkClosed(applicationId: string, actor: AuditActor): Promise<void> {
    try {
      await this.mail.supersede(applicationId, DOCS_LINK_KEYS, actor);
    } catch (err) {
      this.log.error({ ...errorInfo(err), applicationId }, 'Waiting documents emails could not be skipped');
    }
  }

  /** A feedback link stopped working (answered, skipped): that request's waiting feedback emails would carry a dead
      link or ask again. Called after the action's transaction; never fails it. */
  async feedbackLinkClosed(applicationId: string, requestId: string, actor: AuditActor): Promise<void> {
    try {
      await this.mail.supersede(applicationId, FEEDBACK_KEYS, actor, requestId);
    } catch (err) {
      this.log.error({ ...errorInfo(err), applicationId }, 'Waiting feedback emails could not be skipped');
    }
  }

  /* ---------------------------------------------------------------- decide */

  /** M1: send a draft — as made, or with HR's edits — or send a FAILED email again. */
  async send(id: string, dto: SendDraftDto, user: AuthUser): Promise<MailMessageResponse> {
    const scope = hiringScopeOf(user);
    const before = await this.mail.message(id, scope);
    if (!before) throw notFound('mail');
    if (before.status !== 'DRAFT' && before.status !== 'FAILED') {
      throw conflict('mail.not_waiting', 'This email is not waiting to be sent');
    }
    stale(before, dto.updatedAt);
    const copies = (dto.cc ?? before.cc).length + (dto.bcc ?? before.bcc).length;
    if (copies && (await this.mail.hasPrivateLinks(id))) throw privateLinkCopies();
    const subject = dto.subject !== undefined ? dto.subject.replace(/[\r\n\t]+/g, ' ').trim() : undefined;
    const body = dto.body !== undefined ? dto.body.replace(/\r\n?/g, '\n') : undefined;
    const left = unfilledFields(`${subject ?? before.subject}\n${body ?? before.body}`);
    if (left.length) throw missingError('mail.missing_fields', left);
    const saved = await this.mail.decide(
      before,
      { status: 'QUEUED', subject, body, cc: dto.cc, bcc: dto.bcc, missing: [] },
      actorOf(user),
    );
    await this.queue(saved.id);
    return messageResponse((await this.mail.message(id, scope)) ?? saved);
  }

  /** M1: skip a draft — nothing is sent; it stays in the log as SKIPPED. */
  async skip(id: string, dto: SkipDraftDto, user: AuthUser): Promise<MailMessageResponse> {
    const before = await this.mail.message(id, hiringScopeOf(user));
    if (!before) throw notFound('mail');
    if (before.status !== 'DRAFT') throw conflict('mail.not_waiting', 'Only a draft can be skipped');
    stale(before, dto.updatedAt);
    return messageResponse(await this.mail.decide(before, { status: 'SKIPPED' }, actorOf(user)));
  }

  /* ---------------------------------------------------------------- jobs */

  /** The send job. Idempotent: does nothing unless the message is still QUEUED. A retryable failure is thrown so the
      queue tries again; after the last try, or for an error no retry can fix, the message becomes FAILED. */
  async deliver(messageId: string): Promise<void> {
    const m = await this.mail.toSend(messageId);
    if (!m) return;
    let providerId: string | null;
    try {
      const links = m.linksCipher ? (JSON.parse(this.cipher.decrypt(m.linksCipher)) as Record<string, string>) : {};
      ({ providerId } = await this.sender.send({
        from: { name: m.fromName, address: m.fromAddress },
        to: [{ name: m.toName, address: m.toAddress }],
        cc: m.cc.map((address) => ({ address })),
        bcc: m.bcc.map((address) => ({ address })),
        subject: m.subject,
        html: mailHtml(m.body, links),
        text: mailText(m.body, links),
        reference: m.id,
      }));
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'mail.error';
      const final = PERMANENT.has(code) || m.attempts + 1 > RETRIES;
      await this.mail.markFailed(m.id, code, final);
      this.log.warn({ messageId: m.id, code, final }, 'Candidate email not sent');
      if (!final) throw err;
      return;
    }
    // Outside the try: once the server accepted the email, a database hiccup here must not send it a second time.
    await this.mail.markSent(m.id, providerId);
  }

  /** M3: the nightly retention job. */
  async purge(now = new Date()): Promise<number> {
    const count = await this.mail.purgeBefore(retentionCutoff(now));
    if (count) this.log.log({ count }, 'Old candidate emails deleted (24-month retention)');
    return count;
  }

  /* ---------------------------------------------------------------- helpers */

  private async queue(id: string) {
    await this.jobs.send(SEND_QUEUE, { messageId: id }, { key: id });
  }

  private async mailTemplate(id: string) {
    const row = await this.mail.template(id);
    if (!row) throw new AppError('mail.invalid_template', 'That template does not exist');
    return effective(row);
  }

  private async values(applicationId: string) {
    const ctx = await this.mail.context(applicationId);
    return ctx ? mailValues(contextData(ctx, null)) : null;
  }

  private sealLinks(links: Record<string, string>): string | null {
    return Object.keys(links).length ? this.cipher.encrypt(JSON.stringify(links)) : null;
  }
}

type Context = NonNullable<Awaited<ReturnType<MailRepository['context']>>>;

function contextData(
  ctx: Context,
  req: Pick<RuleMailRequest, 'interview' | 'links' | 'feedback'> | null,
): MailContextData {
  const r = ctx.job.requisition;
  const iv = ctx.interviews[0];
  const interview =
    req?.interview ??
    (iv ? { round: iv.round, startsAt: iv.startsAt, timezone: iv.timezone, mode: iv.mode, link: iv.link } : null);
  const offer = ctx.offer && ctx.offer.status !== 'DECLINED' ? ctx.offer : null;
  return {
    candidate: { name: ctx.candidate.name },
    job: {
      title: r.title,
      department: r.department.name,
      city: r.location.city,
      country: r.location.name,
      company: r.company.name,
      recruiter: ctx.job.recruiter?.fullName ?? null,
    },
    interview,
    offer: offer ? { joiningDate: offer.joiningDate, expiryDate: offer.expiryDate, company: offer.company.name } : null,
    docs: ctx.docRequest
      ? {
          dueDate: ctx.docRequest.dueDate,
          linkLastDay: ctx.docRequest.linkIssuedAt
            ? linkLastDay(ctx.docRequest.linkIssuedAt, dayOf(ctx.docRequest.dueDate), r.location.timezone)
            : null,
          items: ctx.docRequest.items,
          referral: { status: ctx.docRequest.refStatus, note: ctx.docRequest.refNote },
        }
      : null,
    // D11: the notice when the job asks for feedback after this interview's round.
    feedback: {
      asks:
        !!ctx.job.candidateFeedbackFormId &&
        !!interview &&
        (ctx.job.candidateFeedbackRounds as string[]).includes(interview.round),
      linkLastDay: req?.feedback?.linkLastDay ?? null,
    },
    links: req?.links,
  };
}

const first = (name: string) => name.trim().split(/\s+/)[0] ?? '';

function stale(m: MailMessageRecord, read: string) {
  if (m.updatedAt.getTime() !== new Date(read).getTime()) {
    throw conflict('mail.changed', 'This email was changed or sent just now. Reload it.');
  }
}

/** A private link (offer, documents, joining form) lets whoever holds it answer as the candidate: it goes to the
    candidate alone, never to a CC / BCC copy. */
function privateLinkCopies() {
  return new AppError(
    'mail.private_link_copies',
    'This email carries the candidate’s private link, so it cannot be copied to anyone else. Remove CC and BCC.',
  );
}

/** What may be logged about an error: its kind, never its message (a database error can repeat the data it got). */
function errorInfo(err: unknown) {
  const e = err as { name?: string; code?: string };
  return { error: e?.name ?? 'Error', code: e?.code ?? null };
}

function missingError(code: string, fields: string[]) {
  return new AppError(
    code,
    `The system cannot fill ${fields.map((f) => `{{${f}}}`).join(', ')}. Replace ${fields.length === 1 ? 'it' : 'them'} with text before sending.`,
    400,
    { fields },
  );
}

export function messageResponse(m: MailMessageRecord): MailMessageResponse {
  return {
    id: m.id,
    candidate: { id: m.candidate.id, name: m.candidate.name },
    application: m.application
      ? { id: m.application.id, jobCode: m.application.job.code, jobTitle: m.application.job.requisition.title }
      : null,
    template: m.templateId || m.templateName ? { id: m.templateId ?? '', name: m.templateName ?? '' } : null,
    trigger: m.trigger,
    status: m.status,
    from: { name: m.fromName, address: m.fromAddress },
    to: { name: m.toName, address: m.toAddress },
    cc: m.cc,
    bcc: m.bcc,
    subject: m.subject,
    body: m.body,
    missing: m.missing,
    attempts: m.attempts,
    errorCode: m.errorCode,
    createdBy: { id: m.createdById, name: m.createdByLabel },
    createdAt: m.createdAt.toISOString(),
    decidedBy: m.decidedBy ? person(m.decidedBy) : null,
    sentAt: m.sentAt?.toISOString() ?? null,
    updatedAt: m.updatedAt.toISOString(),
  };
}
