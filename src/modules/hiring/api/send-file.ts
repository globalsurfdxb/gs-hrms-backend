import type { Response } from 'express';

/** Streams a stored file as an attachment: never a storage link, never sniffed, never cached. */
export function sendFile(res: Response, file: { originalName: string; contentType: string }, bytes: Buffer): void {
  const encodedName = encodeURIComponent(file.originalName).replaceAll("'", '%27');
  res
    .status(200)
    .set({
      'Content-Type': file.contentType,
      'Content-Length': String(bytes.byteLength),
      'Content-Disposition': `attachment; filename*=UTF-8''${encodedName}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    })
    .send(bytes);
}
