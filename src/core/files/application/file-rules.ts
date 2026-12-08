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

/** PDF, PNG, JPG, DOC or DOCX up to 10 MB: the extension, the declared type and the file's first bytes must agree. */
export function checkUpload(file: MultipartUpload | undefined): CheckedUpload {
  if (!file?.buffer?.length) throw new AppError('file.required', 'Choose a file to upload', 400);
  if (file.size > MAX_FILE_BYTES || file.buffer.byteLength > MAX_FILE_BYTES)
    throw new AppError('file.too_large', 'Files must be 10 MB or smaller', 413);
  const originalName = safeFileName(file.originalname);
  const type = TYPES[originalName.toLowerCase().slice(originalName.lastIndexOf('.'))];
  if (!type || file.mimetype !== type.mime || !type.signature(file.buffer))
    throw new AppError('file.type_not_allowed', 'Only valid PDF, PNG, JPG, DOC, and DOCX files are allowed', 400);
  return { bytes: file.buffer, originalName, contentType: type.mime };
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
