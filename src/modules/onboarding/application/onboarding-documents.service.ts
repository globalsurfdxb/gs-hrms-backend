import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { actorOf, SYSTEM_ACTOR, type AuditActor } from '../../../core/audit/audit.service.js';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import {
  checkUpload,
  ModuleFilesService,
  type MultipartUpload,
} from '../../../core/files/application/module-files.service.js';
import { hasPermission, PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { JobsService } from '../../../core/jobs/jobs.service.js';
import type { Prisma, StoredFile } from '../../../generated/prisma/client.js';
import { AppError, forbidden, notFound } from '../../../shared/errors/app-error.js';
import type { OnboardingDocumentSlotsResponse } from '../api/dto/onboarding.response.js';
import {
  isImage,
  requiredDocuments,
  slotOf,
  slotsFor,
  type DocumentSlot,
  type SlotNeeds,
} from '../domain/documents.js';
import { assertEditable, EDITABLE, type Template } from '../domain/onboarding-draft.js';
import { OnboardingRepository, type CaseRecord } from '../infrastructure/onboarding.repository.js';

/* Onboarding documents (O3, spec onboarding-offboarding.md §3 / §9, decided 2026-12-08): one file per slot of the
   location's list (domain/documents.ts), stored through core/files as ONBOARDING_DOCUMENT files — Dropbox for now
   (docs/files.md), a local folder in development — and served only by these routes.
   - Access: Onboarding → View to download, Edit to upload or remove (DRAFT or SENT_BACK); a slot's `needs` adds
     Identity & bank or Salary (View / Edit). Required documents are a warning only (D10).
   - Every change writes an OnboardingEvent and audit rows (the case's and the file's) in one transaction.
   - Submit hands the files to the new employee (`adopt`); a discarded case's files are deleted by the
     `onboarding.purge-documents` job (right after a discard, and daily as a safety net). */

const PURGE_QUEUE = 'onboarding.purge-documents';
const PURGE_BATCH = 50;

type Tx = Prisma.TransactionClient;

@Injectable()
export class OnboardingDocumentsService implements OnModuleInit {
  private readonly log = new Logger(OnboardingDocumentsService.name);

  constructor(
    private readonly cases: OnboardingRepository,
    private readonly files: ModuleFilesService,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register(PURGE_QUEUE, () => this.purgeDiscarded().then(() => undefined), { retryLimit: 3 });
    this.jobs.scheduleDaily(PURGE_QUEUE, '20 3 * * *');
  }

  async upload(
    id: string,
    slotKey: string,
    upload: MultipartUpload | undefined,
    user: AuthUser,
    ip?: string,
  ): Promise<OnboardingDocumentSlotsResponse> {
    const c = await this.found(id);
    const slot = this.slot(c, slotKey);
    assertEditable(c.status);
    assertNeeds(slot.needs, user, 'edit');
    const checked = checkUpload(upload);
    if (slot.imageOnly && !isImage(checked.contentType)) {
      throw new AppError('onboarding.photo_type', `${slot.label} must be a PNG or JPG picture`);
    }
    const actor = actorOf(user);
    const pending = await this.files.put(checked);
    try {
      await this.cases.attachDocument(
        c.id,
        slot,
        (tx, ownerEmployeeId) =>
          this.files.record(
            tx,
            pending,
            { purpose: 'ONBOARDING_DOCUMENT', ownerEmployeeId, uploadedById: user.employeeId },
            { actor, ip },
          ),
        actor,
      );
    } catch (error) {
      await this.files.abandon(pending);
      throw error;
    }
    return documentsView(await this.found(id), user);
  }

  async download(
    id: string,
    slotKey: string,
    user: AuthUser,
    ip?: string,
  ): Promise<{ file: StoredFile; bytes: Buffer }> {
    const c = await this.found(id);
    const slot = this.slot(c, slotKey);
    assertNeeds(slot.needs, user, 'view');
    const file = c.documents.find((d) => d.slot === slot.slot)?.file;
    if (!file) throw notFound('document');
    return { file, bytes: await this.files.read(file, { actor: actorOf(user), ip }) };
  }

  async remove(id: string, slotKey: string, user: AuthUser, ip?: string): Promise<OnboardingDocumentSlotsResponse> {
    const c = await this.found(id);
    const slot = this.slot(c, slotKey);
    assertEditable(c.status);
    assertNeeds(slot.needs, user, 'edit');
    const actor = actorOf(user);
    await this.cases.detachDocument(c.id, slot, (tx, file) => this.files.remove(tx, file, { actor, ip }), actor);
    return documentsView(await this.found(id), user);
  }

  /** Submit: the case's files now belong to the new employee (inside the submit transaction). */
  adopt(tx: Tx, employeeId: string, fileIds: string[], actor: AuditActor): Promise<number> {
    return this.files.assignOwner(tx, fileIds, employeeId, { actor });
  }

  /** After a discard has committed: queue the purge (inline in tests, so it has run when this returns). */
  async purgeSoon(): Promise<void> {
    await this.jobs.send(PURGE_QUEUE, {});
  }

  /** From inside another module's transaction (Hiring's withdraw): a minute later, once that has committed. The job
      only touches DISCARDED cases, so it does nothing if that transaction rolled back. */
  async purgeLater(): Promise<void> {
    await this.jobs.send(PURGE_QUEUE, {}, { delaySeconds: 60 });
  }

  /** Deletes the files of discarded cases, one file per transaction (row and audit, then the bytes). Idempotent. */
  async purgeDiscarded(): Promise<number> {
    let deleted = 0;
    for (const c of await this.cases.discardedWithDocuments(PURGE_BATCH)) {
      let count = 0;
      for (const d of c.documents) {
        const done = await this.cases.purgeDocument(c.id, d.slot, (tx, file) =>
          this.files.remove(tx, file, { actor: SYSTEM_ACTOR }),
        );
        if (done) count += 1;
      }
      if (count) await this.cases.documentsPurged(c.id, count, SYSTEM_ACTOR);
      deleted += count;
    }
    if (deleted) this.log.log({ deleted }, 'Deleted the documents of discarded onboarding cases');
    return deleted;
  }

  private async found(id: string): Promise<CaseRecord> {
    const c = await this.cases.find(id);
    if (!c) throw notFound('onboarding');
    return c;
  }

  /** A slot of the case's location list; anything else is 404 document.not_found. */
  private slot(c: CaseRecord, key: string): DocumentSlot {
    const slot = slotOf(c.location.template as Template, key);
    if (!slot) throw notFound('document');
    return slot;
  }
}

const NEEDS = {
  identityBank: { feature: PERMISSIONS.employee.identityBank, name: 'Identity & bank', code: 'identity_bank' },
  salary: { feature: PERMISSIONS.employee.salary, name: 'Salary', code: 'salary' },
} as const;

const mayUse = (needs: SlotNeeds, user: AuthUser, action: 'view' | 'edit') =>
  !needs || hasPermission(user.permissions, NEEDS[needs].feature, action);

function assertNeeds(needs: SlotNeeds, user: AuthUser, action: 'view' | 'edit') {
  if (needs && !mayUse(needs, user, action)) {
    const n = NEEDS[needs];
    throw forbidden(
      `onboarding.${n.code}_required`,
      `${n.name} → ${action === 'edit' ? 'Edit' : 'View'} is needed for this document`,
    );
  }
}

/** The case's slots for this viewer, and the D10 count. A file's details only when the viewer may download it. */
export function documentsView(
  c: Pick<CaseRecord, 'status' | 'location' | 'documents'>,
  user: AuthUser,
): OnboardingDocumentSlotsResponse {
  const template = c.location.template as Template;
  const files = new Map(c.documents.map((d) => [d.slot, d.file]));
  const open = (EDITABLE as readonly string[]).includes(c.status);
  const edit = open && hasPermission(user.permissions, PERMISSIONS.employee.onboarding, 'edit');
  return {
    slots: slotsFor(template).map((s) => {
      const file = files.get(s.slot);
      const readable = mayUse(s.needs, user, 'view');
      return {
        slot: s.slot,
        document: s.document,
        label: s.label,
        required: s.required,
        needs: s.needs,
        imageOnly: s.imageOnly,
        uploaded: !!file,
        file:
          file && readable
            ? {
                fileName: file.originalName,
                contentType: file.contentType,
                sizeBytes: file.sizeBytes,
                uploadedAt: file.createdAt.toISOString(),
              }
            : null,
        canDownload: !!file && readable,
        canChange: edit && mayUse(s.needs, user, 'edit'),
      };
    }),
    required: requiredDocuments(template, new Set(files.keys())),
  };
}
