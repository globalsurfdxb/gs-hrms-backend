import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from '../../../shared/errors/app-error.js';
import {
  FileStores,
  MAX_FILE_BYTES,
  assertStorageKey,
  type FileStorageProvider,
} from '../infrastructure/file-storage.js';
import { LocalDiskStorageProvider } from '../infrastructure/local-disk-storage.provider.js';
import { assertServable, checkUpload, safeFileName } from './file-rules.js';

const pdf = Buffer.from('%PDF-1.7\n…');
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const upload = (originalname: string, mimetype: string, buffer: Buffer) => ({
  originalname,
  mimetype,
  buffer,
  size: buffer.byteLength,
});
const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as AppError).code;
  }
  return 'ok';
};

describe('checkUpload', () => {
  it('accepts a file whose extension, declared type and first bytes agree', () => {
    expect(checkUpload(upload('Passport.PDF', 'application/pdf', pdf))).toEqual({
      bytes: pdf,
      originalName: 'Passport.PDF',
      contentType: 'application/pdf',
    });
    expect(checkUpload(upload('photo.png', 'image/png', png)).contentType).toBe('image/png');
  });

  it('refuses a renamed or mislabelled file', () => {
    expect(code(() => checkUpload(upload('cv.pdf', 'application/pdf', png)))).toBe('file.type_not_allowed');
    expect(code(() => checkUpload(upload('cv.pdf', 'image/png', pdf)))).toBe('file.type_not_allowed');
    expect(code(() => checkUpload(upload('run.exe', 'application/pdf', pdf)))).toBe('file.type_not_allowed');
    expect(code(() => checkUpload(upload('page.html', 'text/html', Buffer.from('<html>'))))).toBe(
      'file.type_not_allowed',
    );
  });

  it('keeps to the types a module allows, and names them', () => {
    const only = ['.pdf', '.png', '.jpg', '.jpeg'] as const;
    expect(checkUpload(upload('scan.png', 'image/png', png), only).contentType).toBe('image/png');
    const docx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]);
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    expect(code(() => checkUpload(upload('cv.docx', mime, docx)))).toBe('ok');
    expect(code(() => checkUpload(upload('cv.docx', mime, docx), only))).toBe('file.type_not_allowed');
    expect(() => checkUpload(upload('cv.docx', mime, docx), only)).toThrow('Only valid PDF, PNG, and JPG files');
  });

  it('needs a file and keeps to 10 MB', () => {
    expect(code(() => checkUpload(undefined))).toBe('file.required');
    expect(code(() => checkUpload(upload('a.pdf', 'application/pdf', Buffer.alloc(0))))).toBe('file.required');
    const big = Buffer.concat([pdf, Buffer.alloc(MAX_FILE_BYTES)]);
    expect(code(() => checkUpload(upload('a.pdf', 'application/pdf', big)))).toBe('file.too_large');
  });
});

describe('safeFileName', () => {
  it('keeps the base name only, without control characters', () => {
    expect(safeFileName('C:\\Users\\me\\..\\Passport.pdf')).toBe('Passport.pdf');
    expect(safeFileName('../../etc/pass\u0000wd.pdf')).toBe('passwd.pdf');
  });

  it('needs an extension and at most 180 characters', () => {
    expect(code(() => safeFileName('README'))).toBe('file.invalid_name');
    expect(code(() => safeFileName(`${'a'.repeat(177)}.pdf`))).toBe('file.invalid_name');
  });
});

describe('LocalDiskStorageProvider', () => {
  const key = '0190b1c2-7d4e-4a5b-9c6d-7e8f9a0b1c2d';
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hrms-files-spec-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('stores, reads and deletes by key; deleting again succeeds', async () => {
    const store = new LocalDiskStorageProvider(join(dir, 'files'));
    await store.put(key, pdf, 'application/pdf');
    expect(await store.get(key)).toEqual(pdf);
    await store.delete(key);
    await store.delete(key);
    await expect(store.get(key)).rejects.toMatchObject({ code: 'file.storage_failed' });
  });

  it('never overwrites a stored file, and takes only generated keys', async () => {
    const store = new LocalDiskStorageProvider(dir);
    await store.put(key, pdf, 'application/pdf');
    await expect(store.put(key, png, 'image/png')).rejects.toMatchObject({ code: 'file.storage_failed' });
    expect(await store.get(key)).toEqual(pdf);
    await expect(store.put('../escape', pdf, 'application/pdf')).rejects.toMatchObject({ code: 'file.invalid_key' });
  });

  it('refuses to read a stored file over the download limit', async () => {
    const store = new LocalDiskStorageProvider(dir);
    await writeFile(join(dir, key), Buffer.alloc(MAX_FILE_BYTES + 1));
    await expect(store.get(key)).rejects.toMatchObject({ code: 'file.too_large' });
  });
});

describe('FileStores', () => {
  const local = { name: 'LOCAL' } as FileStorageProvider;

  it('writes to the configured store and reads each file from the store it was written to', () => {
    const stores = new FileStores({ LOCAL: local }, 'LOCAL');
    expect(stores.current()).toBe(local);
    expect(stores.of('LOCAL')).toBe(local);
    expect(code(() => stores.of('DROPBOX'))).toBe('file.storage_disabled');
  });

  it('refuses to store when storage is disabled, and still reads a configured store', () => {
    const stores = new FileStores({ LOCAL: local }, null);
    expect(code(() => stores.current())).toBe('file.storage_disabled');
    expect(stores.of('LOCAL')).toBe(local);
  });

  it('accepts only generated UUID keys', () => {
    expect(code(() => assertStorageKey('0190b1c2-7d4e-4a5b-9c6d-7e8f9a0b1c2d'))).toBe('ok');
    expect(code(() => assertStorageKey('../other/0190b1c2-7d4e-4a5b-9c6d-7e8f9a0b1c2d'))).toBe('file.invalid_key');
    expect(code(() => assertStorageKey('------------------------------------'))).toBe('file.invalid_key');
  });
});

describe('assertServable (D6 malware scan)', () => {
  it('serves files that need no scan or that the scan passed', () => {
    expect(() => assertServable({ scanStatus: 'NOT_SCANNED' })).not.toThrow();
    expect(() => assertServable({ scanStatus: 'CLEAN' })).not.toThrow();
  });

  it('holds a file while its scan is pending and refuses an infected one', () => {
    expect(() => assertServable({ scanStatus: 'PENDING' })).toThrow(
      expect.objectContaining({ code: 'file.scan_pending', status: 409 }),
    );
    expect(() => assertServable({ scanStatus: 'INFECTED' })).toThrow(
      expect.objectContaining({ code: 'file.infected', status: 409 }),
    );
  });
});
