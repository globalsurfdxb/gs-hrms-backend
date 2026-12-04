import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';
import type { Env } from '../../config/env.js';
import { AppError } from '../../shared/errors/app-error.js';

/* Outgoing email (docs/modules/platform.md "Jobs, files, mail, PDF"). SMTP for now — Mailpit locally
   (http://localhost:8025 shows what was sent); Microsoft Graph in Azure comes as a second transport behind the same
   `send` once the app registration exists (decided 2026-12-04, M4: the account is server configuration, not a screen).
   Callers send from a background job (core/jobs), never inside a request, and keep their own log of what was sent.
   Security: header values are stripped of line breaks (no header injection); the HTML must already be sanitised and
   its merge values escaped by the caller; message content is never logged. */

export interface MailAddress {
  name?: string;
  address: string;
}

export interface OutgoingMail {
  from: MailAddress;
  replyTo?: MailAddress;
  to: MailAddress[];
  cc?: MailAddress[];
  bcc?: MailAddress[];
  subject: string;
  /** A complete, sanitised HTML body. */
  html: string;
  /** Plain-text alternative; derived from the HTML when left out. */
  text?: string;
  /** Our own id for the message (e.g. the mail log row), sent as a header so replies and bounces can be traced. */
  reference?: string;
}

export interface SentMail {
  /** The transport's message id, when it gives one. */
  providerId: string | null;
}

/** Header-safe: no CR / LF (header injection), trimmed, bounded. */
export const headerSafe = (value: string, max = 998): string =>
  value
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, max);

const BLOCKS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'tr', 'table', 'blockquote']);
const ENTITIES: Record<string, string> = { nbsp: ' ', lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' };

/** A readable plain-text version of simple letter-like HTML (the sanitised bodies we send): line breaks for blocks,
    bullets for list items, a link's address after its text. One linear pass — the HTML comes from templates people
    edit, so no backtracking patterns. */
export function textOf(html: string): string {
  let out = '';
  const links: (string | null)[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    const gt = html.indexOf('>', lt);
    if (gt < 0) break;
    const tag = html.slice(lt + 1, gt);
    const closing = tag.startsWith('/');
    const name = (closing ? tag.slice(1) : tag).trim().split(/[\s/]/, 1)[0]?.toLowerCase() ?? '';
    if (name === 'br') out += '\n';
    else if (closing && BLOCKS.has(name)) out += '\n';
    else if (!closing && name === 'li') out += '• ';
    else if (!closing && name === 'a') links.push(/href="([^"]*)"/i.exec(tag)?.[1] ?? null);
    else if (closing && name === 'a') {
      const href = links.pop();
      if (href) out += ` (${href})`;
    }
    i = gt + 1;
  }
  return out
    .replace(/&(nbsp|lt|gt|quot|#39|amp);/g, (_m, e: string) => ENTITIES[e] ?? '')
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const notConfigured = () =>
  new AppError('mail.not_configured', 'Email sending is not set up on this server (SMTP_URL)', 503);

const address = (a: MailAddress) => ({ name: a.name ? headerSafe(a.name, 120) : '', address: headerSafe(a.address) });

@Injectable()
export class MailService {
  private readonly log = new Logger(MailService.name);
  private transporter: Transporter | null = null;

  constructor(private readonly config: ConfigService<Env, true>) {}

  /** True when a transport is configured; screens show "sending is off" otherwise. */
  get configured(): boolean {
    return !!this.config.get('SMTP_URL', { infer: true });
  }

  /** Which transport sends (for the status screen). */
  get transport(): 'SMTP' | 'NONE' {
    return this.configured ? 'SMTP' : 'NONE';
  }

  /** Sends one message. Throws on failure so the job is retried; the error carries no message content. */
  async send(m: OutgoingMail): Promise<SentMail> {
    if (!m.to.length) throw new AppError('mail.no_recipient', 'The message has no recipient');
    const info = await this.smtp()
      .sendMail({
        from: address(m.from),
        replyTo: m.replyTo ? address(m.replyTo) : undefined,
        to: m.to.map(address),
        cc: m.cc?.map(address),
        bcc: m.bcc?.map(address),
        subject: headerSafe(m.subject),
        html: m.html,
        text: m.text ?? textOf(m.html),
        headers: m.reference ? { 'X-HRMS-Reference': headerSafe(m.reference, 100) } : undefined,
        disableFileAccess: true,
        disableUrlAccess: true,
      })
      .catch((err: unknown) => {
        // Only the transport's error code / response, never the message.
        const e = err as { code?: string; responseCode?: number };
        this.log.warn({ code: e.code, responseCode: e.responseCode, reference: m.reference }, 'Mail send failed');
        throw new AppError('mail.send_failed', 'The mail server did not accept the message', 502, {
          code: e.code ?? null,
          responseCode: e.responseCode ?? null,
        });
      });
    return { providerId: typeof info.messageId === 'string' ? info.messageId : null };
  }

  private smtp(): Transporter {
    const url = this.config.get('SMTP_URL', { infer: true });
    if (!url) throw notConfigured();
    this.transporter ??= nodemailer.createTransport(url);
    return this.transporter;
  }
}
