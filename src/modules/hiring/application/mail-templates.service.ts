import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { MailService } from '../../../core/mail/mail.service.js';
import { AppError, conflict, notFound } from '../../../shared/errors/app-error.js';
import type {
  PreviewMailTemplateDto,
  SaveMailSettingsDto,
  SaveMailTemplateDto,
  SetMailRuleDto,
} from '../api/dto/mail.dto.js';
import type {
  MailPreviewResponse,
  MailRuleResponse,
  MailSettingsResponse,
  MailTemplateListResponse,
  MailTemplateResponse,
} from '../api/dto/mail.response.js';
import { person } from '../api/dto/common.response.js';
import {
  ATTACHMENT_OPTIONS,
  BUILT_IN_TEMPLATES,
  MAIL_FIELDS,
  mailHtml,
  mailText,
  RULE_INFO,
  RULE_KEYS,
  renderMail,
  ruleWarnings,
  sampleValues,
  TEMPLATE_CATEGORIES,
  unknownFields,
  type RuleKey,
  type TemplateText,
} from '../domain/mail-templates.js';
import {
  MailRepository,
  type MailRuleRecord,
  type MailSettingsRecord,
  type MailTemplateRecord,
  type TemplateData,
} from '../infrastructure/mail.repository.js';
import { assertFullHiringAccess } from './hiring-access.js';

/* Email templates, stage rules and the sender settings (hiring step 8b, BR-HIR-035…038). No HTTP and no Prisma.
   Who: Offers permission AND full hiring access, as letter templates (Q3 interim, decided 2026-12-03) — the frontend
   shows these screens to full hiring access only. Which mailbox sends is server configuration (M4): the API only says
   whether sending is set up. */

/** Frontend DEFAULT_SETTINGS. */
export const DEFAULT_SENDER = {
  fromName: 'Global Surf IT Careers',
  fromAddress: 'careers@globalsurf.ae',
  signature: '',
};

/** A template as used: a built-in's default text while nobody has edited it, otherwise the row's own. */
export interface EffectiveTemplate extends TemplateText {
  id: string;
  builtIn: boolean;
  edited: boolean;
}

export function effective(row: MailTemplateRecord): EffectiveTemplate {
  if (row.name === null) {
    const d = BUILT_IN_TEMPLATES[row.id];
    if (!d) throw new Error(`Built-in template ${row.id} has no default text`);
    return { ...d, id: row.id, builtIn: true, edited: false };
  }
  return {
    id: row.id,
    builtIn: row.builtIn,
    edited: row.builtIn,
    name: row.name,
    category: row.category!,
    subject: row.subject!,
    body: row.body!,
    locationId: row.locationId,
    attachments: row.attachments,
  };
}

@Injectable()
export class MailTemplatesService {
  constructor(
    private readonly mail: MailRepository,
    private readonly sender: MailService,
  ) {}

  /* ---------------------------------------------------------------- templates */

  async templates(user: AuthUser): Promise<MailTemplateListResponse> {
    assertFullHiringAccess(user);
    const [rows, rules] = await Promise.all([this.mail.templates(), this.mail.rules()]);
    const templates = rows
      .map((r) => templateResponse(r, rules))
      .sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name));
    return {
      templates,
      fields: MAIL_FIELDS.map((f) => ({ key: f.key, label: f.label, sample: f.sample, marker: f.marker ?? null })),
      categories: [...TEMPLATE_CATEGORIES],
      attachmentOptions: [...ATTACHMENT_OPTIONS],
    };
  }

  async template(id: string, user: AuthUser): Promise<MailTemplateResponse> {
    assertFullHiringAccess(user);
    const row = await this.mail.template(id);
    if (!row) throw notFound('mail_template');
    return templateResponse(row, await this.mail.rules());
  }

  /** BR-HIR-036: a new template (never a built-in). */
  async create(dto: SaveMailTemplateDto, user: AuthUser): Promise<MailTemplateResponse> {
    assertFullHiringAccess(user);
    const data = await this.checked(dto, null);
    const saved = await this.mail.createTemplate(`tpl-${randomUUID()}`, data, actorOf(user));
    return templateResponse(saved, await this.mail.rules());
  }

  /** BR-HIR-036: change a template; a built-in stays a built-in (and can be reset). */
  async update(id: string, dto: SaveMailTemplateDto, user: AuthUser): Promise<MailTemplateResponse> {
    assertFullHiringAccess(user);
    const before = await this.mail.template(id);
    if (!before) throw notFound('mail_template');
    guard(before.updatedAt, dto.updatedAt);
    const data = await this.checked(dto, id);
    const saved = await this.mail.updateTemplate(before, data, actorOf(user));
    return templateResponse(saved, await this.mail.rules());
  }

  /** A built-in back to its default text (it follows the default again). */
  async reset(id: string, user: AuthUser): Promise<MailTemplateResponse> {
    assertFullHiringAccess(user);
    const before = await this.mail.template(id);
    if (!before) throw notFound('mail_template');
    if (!before.builtIn) throw conflict('mail_template.not_built_in', 'Only a built-in template can be reset');
    if (before.name === null) throw conflict('mail_template.not_edited', 'This template already has its default text');
    const saved = await this.mail.updateTemplate(before, null, actorOf(user));
    return templateResponse(saved, await this.mail.rules());
  }

  /** BR-HIR-037: built-ins are never deleted; a template a stage email sends cannot be deleted. */
  async remove(id: string, user: AuthUser): Promise<void> {
    assertFullHiringAccess(user);
    const before = await this.mail.template(id);
    if (!before) throw notFound('mail_template');
    if (before.builtIn)
      throw conflict('mail_template.built_in', 'A built-in template cannot be deleted. Reset it instead.');
    await this.mail.deleteTemplate(before, actorOf(user));
  }

  /** A template filled with sample values and the signature, as text and as the HTML that would be sent. */
  async preview(dto: PreviewMailTemplateDto, user: AuthUser): Promise<MailPreviewResponse> {
    assertFullHiringAccess(user);
    let text: Pick<TemplateText, 'subject' | 'body'>;
    if (dto.templateId !== undefined) {
      const row = await this.mail.template(dto.templateId);
      if (!row) throw notFound('mail_template');
      text = effective(row);
    } else {
      text = { subject: dto.subject ?? '', body: dto.body ?? '' };
    }
    const settings = await this.senderSettings();
    const r = renderMail(text, sampleValues(), settings.signature);
    return {
      subject: r.subject,
      text: mailText(r.body, r.links),
      html: mailHtml(r.body, r.links),
      unknownFields: unknownFields(`${text.subject}\n${text.body}`),
    };
  }

  /* ---------------------------------------------------------------- rules */

  async rules(user: AuthUser): Promise<MailRuleResponse[]> {
    assertFullHiringAccess(user);
    const [rules, rows] = await Promise.all([this.mail.rules(), this.mail.templates()]);
    const byId = new Map(rows.map((r) => [r.id, effective(r)]));
    return RULE_KEYS.flatMap((k) => {
      const r = rules.find((x) => x.key === k);
      return r ? [ruleResponse(r, r.templateId ? (byId.get(r.templateId) ?? null) : null)] : [];
    });
  }

  /** BR-HIR-038: choose a rule's template and mode. Sending needs a template; a mismatch is only a warning. */
  async setRule(key: RuleKey, dto: SetMailRuleDto, user: AuthUser): Promise<MailRuleResponse> {
    assertFullHiringAccess(user);
    const before = await this.mail.rule(key);
    if (!before) throw notFound('mail_rule');
    guard(before.updatedAt, dto.updatedAt);
    if (dto.mode !== 'OFF' && !dto.templateId) {
      throw new AppError('mail_rule.template_required', 'Choose the template this stage email sends');
    }
    const row = dto.templateId ? await this.mail.template(dto.templateId) : null;
    if (dto.templateId && !row) throw new AppError('mail_rule.invalid_template', 'That template does not exist');
    const saved = await this.mail.setRule(before, dto.templateId, dto.mode, actorOf(user));
    return ruleResponse(saved, row ? effective(row) : null);
  }

  /* ---------------------------------------------------------------- settings */

  async settings(user: AuthUser): Promise<MailSettingsResponse> {
    assertFullHiringAccess(user);
    return this.settingsResponse(await this.mail.settings());
  }

  async saveSettings(dto: SaveMailSettingsDto, user: AuthUser): Promise<MailSettingsResponse> {
    assertFullHiringAccess(user);
    const before = await this.mail.settings();
    const saved = await this.mail.saveSettings(
      { fromName: dto.fromName, fromAddress: dto.fromAddress, signature: dto.signature.trim() },
      before,
      dto.updatedAt ? new Date(dto.updatedAt) : null,
      actorOf(user),
    );
    return this.settingsResponse(saved);
  }

  /** The sender and signature emails use now. */
  async senderSettings(): Promise<{ fromName: string; fromAddress: string; signature: string }> {
    const s = await this.mail.settings();
    return s ? { fromName: s.fromName, fromAddress: s.fromAddress, signature: s.signature } : DEFAULT_SENDER;
  }

  /* ---------------------------------------------------------------- helpers */

  private settingsResponse(s: MailSettingsRecord | null): MailSettingsResponse {
    const v = s ?? DEFAULT_SENDER;
    return {
      fromName: v.fromName,
      fromAddress: v.fromAddress,
      signature: v.signature,
      saved: s !== null,
      updatedAt: s?.updatedAt.toISOString() ?? null,
      updatedBy: s ? person(s.updatedBy) : null,
      sending: { configured: this.sender.configured, transport: this.sender.transport, teamsLinks: false },
    };
  }

  /** BR-HIR-036: known fields only, a one-line subject, an existing location, a name no other template has. */
  private async checked(dto: SaveMailTemplateDto, id: string | null): Promise<TemplateData> {
    const subject = dto.subject.replace(/[\r\n\t]+/g, ' ').trim();
    const unknown = unknownFields(`${subject}\n${dto.body}`);
    if (unknown.length) {
      throw new AppError(
        'mail_template.unknown_fields',
        `The system cannot fill ${unknown.map((f) => `{{${f}}}`).join(', ')}. Remove or correct them.`,
        400,
        { fields: unknown },
      );
    }
    const locationId = dto.locationId ?? null;
    if (locationId && !(await this.mail.location(locationId))) {
      throw new AppError('mail_template.invalid_location', 'Choose an existing location, or every location');
    }
    // Untouched built-ins have their names in code, so the database index alone cannot see them.
    const taken = (await this.mail.templates())
      .filter((r) => r.id !== id)
      .some((r) => effective(r).name.toLowerCase() === dto.name.toLowerCase());
    if (taken) throw conflict('mail_template.name_taken', 'Another template already has this name');
    return {
      name: dto.name,
      category: dto.category,
      subject,
      body: dto.body.replace(/\r\n?/g, '\n'),
      locationId,
      attachments: dto.attachments ?? [],
    };
  }
}

/** Optimistic concurrency on what the client read (null = never changed). */
function guard(current: Date | null, read: string | undefined) {
  if (read === undefined) return;
  if ((current?.getTime() ?? null) !== new Date(read).getTime()) {
    throw conflict('mail.stale', 'Someone else changed this just now. Reload it and try again.');
  }
}

function templateResponse(row: MailTemplateRecord, rules: MailRuleRecord[]): MailTemplateResponse {
  const t = effective(row);
  return {
    id: t.id,
    builtIn: t.builtIn,
    edited: t.edited,
    name: t.name,
    category: t.category,
    subject: t.subject,
    body: t.body,
    location: row.location ? { id: row.location.id, name: row.location.city } : null,
    attachments: t.attachments,
    usedBy: RULE_KEYS.filter((k) => rules.some((r) => r.key === k && r.templateId === t.id && r.mode !== 'OFF')),
    updatedAt: row.updatedAt?.toISOString() ?? null,
    updatedBy: row.updatedBy ? person(row.updatedBy) : null,
  };
}

function ruleResponse(r: MailRuleRecord, t: EffectiveTemplate | null): MailRuleResponse {
  return {
    key: r.key,
    label: RULE_INFO[r.key].label,
    when: RULE_INFO[r.key].when,
    mode: r.mode,
    template: t ? { id: t.id, name: t.name } : null,
    warnings: ruleWarnings(r.key, t),
    updatedAt: r.updatedAt?.toISOString() ?? null,
    updatedBy: r.updatedBy ? person(r.updatedBy) : null,
  };
}
