import { mkdir, open, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AppError } from '../../../shared/errors/app-error.js';
import { MAX_FILE_BYTES, assertStorageKey, type FileStorageProvider } from './file-storage.js';

/* Development and test store: one file per key in a local folder (FILE_LOCAL_DIR, git-ignored), never overwritten.
   The env check refuses it in production, so nobody needs Dropbox credentials locally or in CI. */
export class LocalDiskStorageProvider implements FileStorageProvider {
  readonly name = 'LOCAL' as const;
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = resolve(dir);
  }

  async put(key: string, bytes: Buffer, _contentType: string): Promise<void> {
    const path = this.path(key);
    await this.call('upload', async () => {
      await mkdir(this.dir, { recursive: true });
      await writeFile(path, bytes, { flag: 'wx' });
    });
  }

  get(key: string): Promise<Buffer> {
    const path = this.path(key);
    return this.call('download', async () => {
      // One open file for the size check and the read, so the file checked is the file read (no race).
      const file = await open(path, 'r');
      try {
        if ((await file.stat()).size > MAX_FILE_BYTES)
          throw new AppError('file.too_large', 'The stored file exceeds the download limit', 502);
        return await file.readFile();
      } finally {
        await file.close();
      }
    });
  }

  async delete(key: string): Promise<void> {
    const path = this.path(key);
    await this.call('delete', () => rm(path, { force: true }));
  }

  private path(key: string): string {
    assertStorageKey(key);
    return join(this.dir, key);
  }

  private async call<T>(operation: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('file.storage_failed', `File ${operation} failed`, 502);
    }
  }
}
