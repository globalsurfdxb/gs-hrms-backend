import { INestApplication } from '@nestjs/common';
import { createServer, type AddressInfo, type Server } from 'node:net';
import type { App } from 'supertest/types.js';
import { SYSTEM_ACTOR } from '../../src/core/audit/audit.service.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { FileScanService } from '../../src/core/files/application/file-scan.service.js';
import { ModuleFilesService } from '../../src/core/files/application/module-files.service.js';
import { JobsService } from '../../src/core/jobs/jobs.service.js';
import { FILE_STORES, type FileStores } from '../../src/core/files/infrastructure/file-storage.js';
import { FilesRepository } from '../../src/core/files/infrastructure/files.repository.js';
import { createTestApp } from '../app.js';
import { PDF, removeStoredFile, storedFileExists } from '../files.js';

/** A stand-in clamd on a free port: answers FOUND when the streamed bytes hold "EVIL", otherwise OK. */
function fakeClamd(): Promise<{ server: Server; port: number }> {
  const server = createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('data', (data: Buffer) => {
      buf = Buffer.concat([buf, data]);
      if (buf.subarray(buf.length - 4).readUInt32BE(0) !== 0) return; // until the zero-length end chunk
      socket.end(buf.includes('EVIL') ? 'stream: Fake.Evil FOUND\0' : 'stream: OK\0');
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as AddressInfo).port })),
  );
}

/* core/files malware scan (job distribution B0, D6) against a fake clamd: a file saved with `scan: true` is PENDING
   and not served; the scan job marks it CLEAN (served) or INFECTED (bytes deleted, refused), audited as the system;
   the sweep queues files left pending; without a scanner nothing is marked clean. Files made here are removed. */
describe('File malware scan', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let files: ModuleFilesService;
  let clamd: Server;
  const created: string[] = [];

  const save = async (bytes: Buffer, scan: boolean) => {
    const pending = await files.put({ originalName: 'cv.pdf', contentType: 'application/pdf', bytes });
    await prisma.$transaction((tx) =>
      files.record(
        tx,
        pending,
        { purpose: 'PREOFFER_DOCUMENT', ownerEmployeeId: null, uploadedById: null, scan },
        { actor: SYSTEM_ACTOR },
      ),
    );
    created.push(pending.id);
    return prisma.storedFile.findUniqueOrThrow({ where: { id: pending.id } });
  };
  const audit = (action: string, entityId: string) =>
    prisma.auditLog.findMany({ where: { action, entityId }, select: { actorLabel: true, after: true } });

  beforeAll(async () => {
    const fake = await fakeClamd();
    clamd = fake.server;
    process.env['CLAMAV_URL'] = `tcp://127.0.0.1:${fake.port}`;
    app = await createTestApp();
    prisma = app.get(PrismaService);
    files = app.get(ModuleFilesService);
  });
  afterAll(async () => {
    delete process.env['CLAMAV_URL'];
    const rows = await prisma.storedFile.findMany({ where: { id: { in: created } } });
    for (const row of rows) await removeStoredFile(row.storageKey);
    await prisma.storedFile.deleteMany({ where: { id: { in: created } } });
    await app.close();
    await new Promise<void>((done) => clamd.close(() => done()));
  });

  it('keeps files from known people NOT_SCANNED and served, as before', async () => {
    const file = await save(PDF, false);
    expect(file).toMatchObject({ scanStatus: 'NOT_SCANNED', scannedAt: null });
    expect((await files.read(file, { actor: SYSTEM_ACTOR })).equals(PDF)).toBe(true);
  });

  it('holds a file PENDING until the scan passes it, then serves it', async () => {
    const file = await save(PDF, true);
    expect(file.scanStatus).toBe('PENDING');
    expect((await audit('file.uploaded', file.id))[0]?.after).toMatchObject({ scanStatus: 'PENDING' });
    await expect(files.read(file, { actor: SYSTEM_ACTOR })).rejects.toMatchObject({ code: 'file.scan_pending' });

    await files.requestScan(file.id); // inline jobs in e2e: scanned at once
    const scanned = await prisma.storedFile.findUniqueOrThrow({ where: { id: file.id } });
    expect(scanned.scanStatus).toBe('CLEAN');
    expect(scanned.scannedAt).toBeInstanceOf(Date);
    expect((await files.read(scanned, { actor: SYSTEM_ACTOR })).equals(PDF)).toBe(true);
    expect(await audit('file.scan_clean', file.id)).toEqual([
      { actorLabel: 'system', after: { purpose: 'PREOFFER_DOCUMENT', scanStatus: 'CLEAN' } },
    ]);

    // Scanning again changes nothing (a retried job).
    expect(await app.get(FileScanService).scan(file.id)).toBeNull();
    expect(await audit('file.scan_clean', file.id)).toHaveLength(1);
  });

  it('deletes an infected file and refuses it, audited with the signature', async () => {
    const file = await save(Buffer.concat([PDF, Buffer.from('EVIL')]), true);
    expect(storedFileExists(file.storageKey)).toBe(true);
    await files.requestScan(file.id);
    const scanned = await prisma.storedFile.findUniqueOrThrow({ where: { id: file.id } });
    expect(scanned.scanStatus).toBe('INFECTED');
    expect(storedFileExists(file.storageKey)).toBe(false);
    await expect(files.read(scanned, { actor: SYSTEM_ACTOR })).rejects.toMatchObject({ code: 'file.infected' });
    expect((await audit('file.infected', file.id))[0]?.after).toEqual({
      purpose: 'PREOFFER_DOCUMENT',
      scanStatus: 'INFECTED',
      signature: 'Fake.Evil',
    });
    // Removing the row later works although the bytes are gone.
    await prisma.$transaction((tx) => files.remove(tx, scanned, { actor: SYSTEM_ACTOR }));
    expect(await prisma.storedFile.findUnique({ where: { id: file.id } })).toBeNull();
  });

  it('the sweep scans files left pending for more than five minutes', async () => {
    const old = await save(PDF, true);
    const fresh = await save(PDF, true);
    await prisma.storedFile.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 6 * 60_000) } });
    await app.get(FileScanService).sweep();
    expect((await prisma.storedFile.findUniqueOrThrow({ where: { id: old.id } })).scanStatus).toBe('CLEAN');
    expect((await prisma.storedFile.findUniqueOrThrow({ where: { id: fresh.id } })).scanStatus).toBe('PENDING');
  });

  it('without a scanner (CLAMAV_URL not set) files stay pending', async () => {
    const file = await save(PDF, true);
    const noScanner = new FileScanService(
      app.get(FilesRepository),
      app.get(JobsService),
      app.get<FileStores>(FILE_STORES),
      null,
    );
    expect(await noScanner.scan(file.id)).toBeNull();
    expect(await noScanner.sweep()).toBe(0);
    expect((await prisma.storedFile.findUniqueOrThrow({ where: { id: file.id } })).scanStatus).toBe('PENDING');
  });

  it('the database keeps the scan time with the answer', async () => {
    const file = await save(PDF, false);
    await expect(prisma.storedFile.update({ where: { id: file.id }, data: { scanStatus: 'CLEAN' } })).rejects.toThrow(
      /stored_files_scanned_at_check/,
    );
  });
});
