import { conflict } from '../../../shared/errors/app-error.js';

/* A candidate's CV (hiring step 7, BR-HIR-053; decided 2026-12-10) — pure rules, no Nest, no Prisma. One current CV
   per candidate, uploaded by HR; a new one replaces it (the old file is deleted). PDF and DOCX only: legacy .doc can
   carry macros and files are not malware-scanned (accepted risk, docs/files.md). Kept until candidate retention is
   decided (Q10) — no automatic deletion yet. */

/** The file types a CV may be (checked by content in core/files' checkUpload). */
export const CV_TYPES = ['.pdf', '.docx'] as const;

/** BR-HIR-053: with a CV file on record its name follows the file — change the file, not the name (409). */
export function assertCvNameFollowsFile(hasFile: boolean, nameChanged: boolean): void {
  if (hasFile && nameChanged) {
    throw conflict('candidate.cv_file', 'The CV is a file: upload a new one or remove it instead of renaming it');
  }
}
