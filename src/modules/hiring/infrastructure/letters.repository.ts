import { Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../../core/audit/audit.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { LetterTemplateSource, Prisma } from '../../../generated/prisma/client.js';
import { conflict } from '../../../shared/errors/app-error.js';
import { PERSON } from './requisitions.repository.js';

/* The only place the hiring module touches Prisma for offer-letter templates and letter settings (step 6a). Templates
   are versions (append-only, trigger): a save adds the next version of its slot; the slot's newest version is the one in
   use (BR-HIR-029). Every write and its audit row share one transaction. Template HTML is not copied into the audit log
   (it can be large) — the row records the slot, version, source and length. */

const VERSION = {
  id: true,
  slot: true,
  locationId: true,
  companyId: true,
  version: true,
  html: true,
  source: true,
  fileName: true,
  createdAt: true,
  createdBy: PERSON,
} as const satisfies Prisma.LetterTemplateSelect;

export type TemplateVersionRecord = Prisma.LetterTemplateGetPayload<{ select: typeof VERSION }>;

const SETTINGS = {
  locationId: true,
  perCompany: true,
  signatoryName: true,
  signatoryTitle: true,
  legalEntity: true,
  footer: true,
  updatedAt: true,
  updatedBy: PERSON,
} as const satisfies Prisma.LetterSettingsSelect;

export type LetterSettingsRecord = Prisma.LetterSettingsGetPayload<{ select: typeof SETTINGS }>;

export interface NewTemplateVersion {
  locationId: string;
  companyId: string | null;
  html: string | null;
  source: LetterTemplateSource;
  fileName: string | null;
}

export interface SettingsInput {
  perCompany: boolean;
  signatoryName: string;
  signatoryTitle: string;
  legalEntity: string;
  footer: string;
}

const AUDIT = { module: 'Hiring', entityType: 'letter_template' } as const;

/** "Dubai" or "Dubai:<company id>" (matches the CHECK in the migration). */
export const slotOf = (locationId: string, companyId: string | null) =>
  companyId ? `${locationId}:${companyId}` : locationId;

@Injectable()
export class LettersRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /* ---------------------------------------------------------------- reads */

  /** Every location with what a letter needs from it, and the active companies that work there. */
  locations() {
    return this.prisma.location.findMany({
      select: {
        id: true,
        name: true,
        template: true,
        timezone: true,
        letterSettings: { select: SETTINGS },
      },
      orderBy: { name: 'asc' },
    });
  }

  location(id: string) {
    return this.prisma.location.findUnique({
      where: { id },
      select: { id: true, name: true, template: true, timezone: true, letterSettings: { select: SETTINGS } },
    });
  }

  /** Active companies that may issue letters in a location (theirs or every location's). */
  companiesAt(locationId: string) {
    return this.prisma.company.findMany({
      where: { status: 'ACTIVE', OR: [{ locationId }, { locationId: null }] },
      select: { id: true, name: true, shortCode: true },
      orderBy: { name: 'asc' },
    });
  }

  company(id: string, locationId: string) {
    return this.prisma.company.findFirst({
      where: { id, status: 'ACTIVE', OR: [{ locationId }, { locationId: null }] },
      select: { id: true, name: true, shortCode: true },
    });
  }

  /** The newest version of each given slot (one query). */
  async latest(slots: string[]): Promise<Map<string, TemplateVersionRecord>> {
    if (!slots.length) return new Map();
    const rows = await this.prisma.letterTemplate.findMany({
      where: { slot: { in: slots } },
      select: VERSION,
      orderBy: [{ slot: 'asc' }, { version: 'desc' }],
      distinct: ['slot'],
    });
    return new Map(rows.map((r) => [r.slot, r]));
  }

  /** A slot's history, newest first, without the HTML of older versions. */
  history(slot: string, take = 50) {
    return this.prisma.letterTemplate.findMany({
      where: { slot },
      select: { ...VERSION, html: false },
      orderBy: { version: 'desc' },
      take,
    });
  }

  /* ---------------------------------------------------------------- writes */

  /** Adds the next version of a slot. Two saves at once: the second gets a 409 (unique slot + version). */
  addVersion(v: NewTemplateVersion, actor: AuditActor) {
    const slot = slotOf(v.locationId, v.companyId);
    return this.prisma.$transaction(async (tx) => {
      const last = await tx.letterTemplate.findFirst({
        where: { slot },
        select: { version: true },
        orderBy: { version: 'desc' },
      });
      const version = (last?.version ?? 0) + 1;
      const saved = await tx.letterTemplate
        .create({ data: { ...v, slot, version, createdById: actor.id! }, select: VERSION })
        .catch((e: unknown) => {
          if ((e as { code?: string }).code === 'P2002') {
            throw conflict('letter_template.changed', 'Someone else saved this template just now. Reload it.');
          }
          throw e;
        });
      await this.audit.record(
        {
          ...AUDIT,
          actor,
          action: v.source === 'RESET' ? 'letter_template.reset' : 'letter_template.saved',
          entityId: saved.id,
          after: {
            slot,
            version,
            source: v.source,
            fileName: v.fileName,
            length: v.html?.length ?? 0,
          },
        },
        tx,
      );
      return saved;
    });
  }

  /** Creates or replaces a location's letter settings. `expectedUpdatedAt` guards against a concurrent save (409). */
  saveSettings(
    locationId: string,
    s: SettingsInput,
    before: LetterSettingsRecord | null,
    expectedUpdatedAt: Date | null,
    actor: AuditActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (before) {
        if (expectedUpdatedAt && before.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw changed();
        const { count } = await tx.letterSettings.updateMany({
          where: { locationId, updatedAt: before.updatedAt },
          data: { ...s, updatedById: actor.id! },
        });
        if (count === 0) throw changed();
      } else {
        await tx.letterSettings.create({ data: { ...s, locationId, updatedById: actor.id! } }).catch((e: unknown) => {
          if ((e as { code?: string }).code === 'P2002') throw changed();
          throw e;
        });
      }
      await this.audit.record(
        {
          module: 'Hiring',
          entityType: 'letter_settings',
          actor,
          action: 'letter_settings.saved',
          entityId: locationId,
          before: before
            ? {
                perCompany: before.perCompany,
                signatoryName: before.signatoryName,
                signatoryTitle: before.signatoryTitle,
                legalEntity: before.legalEntity,
                footer: before.footer,
              }
            : undefined,
          after: { ...s },
        },
        tx,
      );
      return tx.letterSettings.findUniqueOrThrow({ where: { locationId }, select: SETTINGS });
    });
  }
}

const changed = () =>
  conflict('letter_settings.changed', 'Someone else changed these letter settings. Reload them and try again.');
