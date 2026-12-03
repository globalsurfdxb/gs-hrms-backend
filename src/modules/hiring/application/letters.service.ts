import { Injectable } from '@nestjs/common';
import { actorOf } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { PdfService } from '../../../core/pdf/pdf.service.js';
import { AppError, conflict, notFound } from '../../../shared/errors/app-error.js';
import { isBlankHtml, MAX_HTML_LENGTH, sanitizeHtml } from '../../../shared/security/html-sanitizer.js';
import { todayIn } from '../../../shared/time/calendar-day.js';
import type {
  LetterSlotQuery,
  PreviewLetterTemplateDto,
  SaveLetterSettingsDto,
  SaveLetterTemplateDto,
  UploadLetterTemplateDto,
} from '../api/dto/letter.dto.js';
import type {
  LetterLocationResponse,
  LetterPreviewResponse,
  LetterSettingsResponse,
  LetterTemplateResponse,
  LetterTemplateVersionResponse,
  LetterTemplatesOverviewResponse,
} from '../api/dto/letter.response.js';
import { person } from '../api/dto/common.response.js';
import {
  defaultSettings,
  LETTER_FIELDS,
  letterheadFor,
  letterPdfParts,
  letterPreviewDocument,
  resolveTemplate,
  sampleContext,
  unknownFields,
  type Letterhead,
  type LetterSettings,
  type ResolvedTemplate,
} from '../domain/letter-document.js';
import { letterValues, PARENT_SHORT_CODE, renderLetter, type LetterCountry } from '../domain/offer-letter.js';
import { missingFields } from '../domain/offer.rules.js';
import { LetterFileConverter, MAX_TEMPLATE_BYTES } from '../infrastructure/letter-file.converter.js';
import {
  LettersRepository,
  slotOf,
  type LetterSettingsRecord,
  type TemplateVersionRecord,
} from '../infrastructure/letters.repository.js';
import { assertFullHiringAccess } from './hiring-access.js';

/* Offer-letter templates, settings and previews (hiring step 6a, spec §3, BR-HIR-029…033). No HTTP and no Prisma.
   Who: Offers permission AND full hiring access (Super Admin, HR, Talent Acquisition Manager). Decided 2026-12-03 — the
   planned `hiring:operations:settings` permission (Q3) needs the frontend catalogue first, and the frontend stays out
   of scope for now, so the TA Manager can edit too until it exists. Every template is sanitised on the way in. */

export interface MultipartTemplate {
  buffer: Buffer;
  originalname: string;
  size: number;
}

/** What preparing a letter needs for one offer: the template in use, who signs and the letterhead. */
export interface OfferLetterSetup {
  template: ResolvedTemplate;
  settings: LetterSettings;
  letterhead: Letterhead;
}

@Injectable()
export class LettersService {
  constructor(
    private readonly letters: LettersRepository,
    private readonly converter: LetterFileConverter,
    private readonly pdf: PdfService,
  ) {}

  /** Every location: its settings and template slots (the location, then each company working there). */
  async overview(user: AuthUser): Promise<LetterTemplatesOverviewResponse> {
    assertFullHiringAccess(user);
    const locations = await this.letters.locations();
    const companies = await Promise.all(locations.map((l) => this.letters.companiesAt(l.id)));
    const slots = locations.flatMap((l, i) => [
      slotOf(l.id, null),
      ...(companies[i] ?? []).map((c) => slotOf(l.id, c.id)),
    ]);
    const latest = await this.letters.latest(slots);
    const out: LetterLocationResponse[] = locations.map((l, i) => {
      const country = l.template;
      const settings = settingsOf(country, l.id, l.letterSettings);
      const locationSlot = latest.get(slotOf(l.id, null)) ?? null;
      const slot = (company: { id: string; name: string } | null) => {
        const v = latest.get(slotOf(l.id, company?.id ?? null)) ?? null;
        const used = resolveTemplate(country, settings.perCompany, company ? v : null, locationSlot);
        return {
          locationId: l.id,
          company: company ? { id: company.id, name: company.name } : null,
          custom: !!v?.html,
          latest: v ? version(v) : null,
          usedSource: used.source,
        };
      };
      return {
        id: l.id,
        name: l.name,
        country,
        settings: settingsResponse(l.id, settings, l.letterSettings),
        slots: [slot(null), ...(companies[i] ?? []).map((c) => slot(c))],
      };
    });
    return { locations: out, fields: LETTER_FIELDS.map((f) => ({ key: f.key, label: f.label, html: !!f.html })) };
  }

  /** The template in use for a slot (its own, or what it falls back to) and the slot's versions. */
  async template(q: LetterSlotQuery, user: AuthUser, notes: string[] = []): Promise<LetterTemplateResponse> {
    assertFullHiringAccess(user);
    const { location, company } = await this.slot(q);
    const country = location.template;
    const settings = settingsOf(country, location.id, location.letterSettings);
    const own = slotOf(location.id, company?.id ?? null);
    const latest = await this.letters.latest([...new Set([own, slotOf(location.id, null)])]);
    const used = resolveTemplate(
      country,
      // Looking at a company's slot shows what it would use, even while "per company" is off.
      company ? true : settings.perCompany,
      company ? (latest.get(own) ?? null) : null,
      latest.get(slotOf(location.id, null)) ?? null,
    );
    const history = await this.letters.history(own);
    return {
      locationId: location.id,
      company: company ? { id: company.id, name: company.name } : null,
      source: used.source,
      html: used.html,
      unknownFields: unknownFields(used.html),
      notes,
      history: history.map(version),
    };
  }

  /** BR-HIR-030: save a typed / edited template as the slot's next version (sanitised). */
  async save(dto: SaveLetterTemplateDto, user: AuthUser): Promise<LetterTemplateResponse> {
    assertFullHiringAccess(user);
    const { location, company } = await this.slot(dto);
    const html = clean(dto.html);
    await this.letters.addVersion(
      { locationId: location.id, companyId: company?.id ?? null, html, source: 'EDITED', fileName: null },
      actorOf(user),
    );
    return this.template(dto, user);
  }

  /** Upload a Word / HTML / text file: converted on the server, sanitised and saved as the slot's next version. */
  async upload(
    file: MultipartTemplate | undefined,
    dto: UploadLetterTemplateDto,
    user: AuthUser,
  ): Promise<LetterTemplateResponse> {
    assertFullHiringAccess(user);
    if (!file?.buffer?.length) throw new AppError('letter_template.file_required', 'Choose a file to upload');
    if (file.size > MAX_TEMPLATE_BYTES || file.buffer.byteLength > MAX_TEMPLATE_BYTES) {
      throw new AppError('letter_template.too_large', 'That file is larger than 5 MB', 413);
    }
    const { location, company } = await this.slot(dto);
    const fileName = safeName(file.originalname);
    const converted = await this.converter.convert(fileName, file.buffer);
    const html = clean(converted.html, 'That file has no text in it.');
    await this.letters.addVersion(
      { locationId: location.id, companyId: company?.id ?? null, html, source: 'UPLOAD', fileName },
      actorOf(user),
    );
    return this.template(dto, user, converted.notes);
  }

  /** Back to the built-in letter: a RESET version (history is kept). */
  async reset(q: LetterSlotQuery, user: AuthUser): Promise<LetterTemplateResponse> {
    assertFullHiringAccess(user);
    const { location, company } = await this.slot(q);
    const own = slotOf(location.id, company?.id ?? null);
    const current = (await this.letters.latest([own])).get(own);
    if (!current?.html) {
      throw conflict('letter_template.not_custom', 'This slot already uses the built-in letter');
    }
    await this.letters.addVersion(
      { locationId: location.id, companyId: company?.id ?? null, html: null, source: 'RESET', fileName: null },
      actorOf(user),
    );
    return this.template(q, user);
  }

  /** A template filled in with sample values: an HTML page, or a PDF. Nothing is saved. */
  async preview(dto: PreviewLetterTemplateDto, user: AuthUser): Promise<LetterPreviewResponse | Buffer> {
    assertFullHiringAccess(user);
    const { location, company } = await this.slot(dto);
    const country = location.template;
    const settings = settingsOf(country, location.id, location.letterSettings);
    const html = dto.html !== undefined ? clean(dto.html) : (await this.template(dto, user)).html;
    const issuer = company ?? { name: settings.legalEntity, shortCode: PARENT_SHORT_CODE };
    const context = sampleContext(country, settings.signatory, issuer, todayIn(location.timezone));
    const body = renderLetter(html, letterValues({ ...context, legalEntity: settings.legalEntity }));
    const head = letterheadFor(settings, { name: issuer.name, isParent: issuer.shortCode === PARENT_SHORT_CODE });
    if (dto.format === 'pdf') {
      return this.pdf.fromHtml(letterPdfParts(body, head, 'Offer letter preview'));
    }
    return { html: letterPreviewDocument(body, head, 'Offer letter preview'), missing: missingFields(body) };
  }

  async saveSettings(locationId: string, dto: SaveLetterSettingsDto, user: AuthUser): Promise<LetterSettingsResponse> {
    assertFullHiringAccess(user);
    const location = await this.letters.location(locationId);
    if (!location) throw notFound('location');
    const saved = await this.letters.saveSettings(
      locationId,
      {
        perCompany: dto.perCompany,
        signatoryName: dto.signatoryName,
        signatoryTitle: dto.signatoryTitle,
        legalEntity: dto.legalEntity,
        footer: dto.footer
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .join('\n'),
      },
      location.letterSettings,
      dto.updatedAt ? new Date(dto.updatedAt) : null,
      actorOf(user),
    );
    return settingsResponse(locationId, settingsOf(location.template, locationId, saved), saved);
  }

  /* ---------------------------------------------------------------- used by offers */

  /** BR-HIR-029/031: the template, signatory and letterhead for an offer's location and issuing company. */
  async forOffer(
    locationId: string,
    company: { id: string; name: string; shortCode: string },
  ): Promise<OfferLetterSetup> {
    const location = await this.letters.location(locationId);
    if (!location) throw notFound('location');
    const settings = settingsOf(location.template, location.id, location.letterSettings);
    const own = slotOf(location.id, company.id);
    const base = slotOf(location.id, null);
    const latest = await this.letters.latest([own, base]);
    return {
      template: resolveTemplate(
        location.template,
        settings.perCompany,
        latest.get(own) ?? null,
        latest.get(base) ?? null,
      ),
      settings,
      letterhead: letterheadFor(settings, { name: company.name, isParent: company.shortCode === PARENT_SHORT_CODE }),
    };
  }

  /** The letter as a PDF (letterhead and footer on every page). */
  letterPdf(body: string, letterhead: Letterhead, title: string): Promise<Buffer> {
    return this.pdf.fromHtml(letterPdfParts(body, letterhead, title));
  }

  /* ---------------------------------------------------------------- helpers */

  private async slot(q: LetterSlotQuery) {
    const location = await this.letters.location(q.locationId);
    if (!location) throw notFound('location');
    const company = q.companyId ? await this.letters.company(q.companyId, location.id) : null;
    if (q.companyId && !company) {
      throw new AppError('letter_template.invalid_company', 'Choose an active company of this location');
    }
    return { location, company };
  }
}

/** BR-HIR-030: sanitised, not empty, within the size limit. */
export function clean(html: string, emptyMessage = 'The template has no text in it.'): string {
  const out = sanitizeHtml(html);
  if (isBlankHtml(out)) throw new AppError('letter_template.empty', emptyMessage);
  if (out.length > MAX_HTML_LENGTH) {
    throw new AppError('letter_template.too_large', 'The template is too large. Use smaller images.', 413);
  }
  return out;
}

const settingsOf = (country: LetterCountry, locationId: string, s: LetterSettingsRecord | null): LetterSettings =>
  s
    ? {
        perCompany: s.perCompany,
        signatory: { name: s.signatoryName, title: s.signatoryTitle },
        legalEntity: s.legalEntity,
        footer: s.footer,
      }
    : defaultSettings(country, locationId);

function settingsResponse(
  locationId: string,
  s: LetterSettings,
  saved: LetterSettingsRecord | null,
): LetterSettingsResponse {
  return {
    locationId,
    perCompany: s.perCompany,
    signatoryName: s.signatory.name,
    signatoryTitle: s.signatory.title,
    legalEntity: s.legalEntity,
    footer: s.footer,
    saved: saved !== null,
    updatedAt: saved?.updatedAt.toISOString() ?? null,
    updatedBy: saved ? person(saved.updatedBy) : null,
  };
}

const version = (v: Omit<TemplateVersionRecord, 'html'>): LetterTemplateVersionResponse => ({
  id: v.id,
  version: v.version,
  source: v.source,
  fileName: v.fileName,
  createdBy: person(v.createdBy),
  createdAt: v.createdAt.toISOString(),
});

/** The uploaded file's name as stored: no path, no control characters, at most 200 characters. */
const safeName = (name: string) =>
  [...(name.split(/[\\/]/).pop() ?? '')]
    .filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127)
    .join('')
    .trim()
    .slice(0, 200) || 'template';
