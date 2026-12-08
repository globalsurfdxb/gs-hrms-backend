import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

/* The e2e file store: the local disk folder that test/setup-env.ts points the app at. */
const dir = () => process.env['FILE_LOCAL_DIR']!;

export function storedFileExists(storageKey: string): boolean {
  return existsSync(join(dir(), storageKey));
}

export async function removeStoredFile(storageKey: string): Promise<void> {
  await rm(join(dir(), storageKey), { force: true });
}

export const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
