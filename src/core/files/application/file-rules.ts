import type { StoredFile } from '../../../generated/prisma/client.js';
import { AppError } from '../../../shared/errors/app-error.js';
import { MAX_FILE_BYTES } from '../infrastructure/file-storage.js';

/* Pure upload rules of core/files (no I/O): what may be stored. */

export { MAX_FILE_BYTES };

const TYPES: Record<string, { mime: string; signature: (bytes: Buffer) => boolean }> = {
  '.pdf': { mime: 'application/pdf', signature: (b) => b.subarray(0, 5).toString() === '%PDF-' },
  '.png': {
    mime: 'image/png',
    signature: (b) => b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  },
  '.jpg': { mime: 'image/jpeg', signature: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.jpeg': { mime: 'image/jpeg', signature: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.doc': {
    mime: 'application/msword',
    signature: (b) => b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
  },
  '.docx': {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    signature: (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && [0x03, 0x05, 0x07].includes(b[2]),
  },
};

export interface MultipartUpload {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

export interface CheckedUpload {
  bytes: Buffer;
  originalName: string;
  contentType: string;
}

export type UploadExtension = '.pdf' | '.png' | '.jpg' | '.jpeg' | '.doc' | '.docx';

const ALL_TYPES = Object.keys(TYPES) as UploadExtension[];

/** PDF, PNG, JPG, DOC or DOCX up to 10 MB: the extension, the declared type and the file's first bytes must agree.
    A module may allow fewer types (`only`, e.g. a candidate's pre-offer documents: PDF, PNG and JPG). */
export function checkUpload(
  file: MultipartUpload | undefined,
  only: readonly UploadExtension[] = ALL_TYPES,
): CheckedUpload {
  if (!file?.buffer?.length) throw new AppError('file.required', 'Choose a file to upload', 400);
  if (file.size > MAX_FILE_BYTES || file.buffer.byteLength > MAX_FILE_BYTES)
    throw new AppError('file.too_large', 'Files must be 10 MB or smaller', 413);
  const originalName = safeFileName(file.originalname);
  const extension = originalName.toLowerCase().slice(originalName.lastIndexOf('.')) as UploadExtension;
  const type = only.includes(extension) ? TYPES[extension] : undefined;
  if (!type || file.mimetype !== type.mime || !type.signature(file.buffer))
    throw new AppError('file.type_not_allowed', `Only valid ${typeNames(only)} files are allowed`, 400);
  return { bytes: file.buffer, originalName, contentType: type.mime };
}

/** "PDF, PNG, JPG, DOC, and DOCX", or "PDF and DOCX" — .jpeg is shown as JPG. */
function typeNames(only: readonly UploadExtension[]): string {
  const names = [...new Set(only.map((e) => (e === '.jpeg' ? 'JPG' : e.slice(1).toUpperCase())))];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return names.length > 1 ? `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}` : (names[0] ?? '');
}

/** The base name without control characters; 1–180 characters with an extension. */
export function safeFileName(value: string): string {
  const name = value
    .replaceAll('\\', '/')
    .split('/')
    .at(-1)
    ?.split('')
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('')
    .trim();
  if (!name || name.length > 180 || !name.includes('.'))
    throw new AppError('file.invalid_name', 'Invalid file name', 400);
  return name;
}

/** Only files that were never meant to be scanned, or that the scan passed, are served. */
export function assertServable(file: Pick<StoredFile, 'scanStatus'>): void {
  if (file.scanStatus === 'PENDING')
    throw new AppError(
      'file.scan_pending',
      'The file is still being checked for viruses. Try again in a few minutes',
      409,
    );
  if (file.scanStatus === 'INFECTED')
    throw new AppError('file.infected', 'The file contained malware and was deleted', 409);
}
