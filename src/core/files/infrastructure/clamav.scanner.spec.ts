import { createServer, type AddressInfo, type Server } from 'node:net';
import { ClamavScanner, parseClamavUrl, verdictOf } from './clamav.scanner.js';

/** A stand-in clamd: reads the INSTREAM chunks and answers like ClamAV (FOUND when the bytes hold "EVIL"). */
function fakeClamd(
  answer?: (bytes: Buffer) => string | null,
): Promise<{ server: Server; port: number; got: Buffer[] }> {
  const got: Buffer[] = [];
  const server = createServer((socket) => {
    let buf = Buffer.alloc(0);
    let body = Buffer.alloc(0);
    let commandSeen = false;
    socket.on('data', (data: Buffer) => {
      buf = Buffer.concat([buf, data]);
      if (!commandSeen) {
        const end = buf.indexOf(0);
        if (end < 0) return;
        if (buf.subarray(0, end).toString() !== 'zINSTREAM') return void socket.end('UNKNOWN COMMAND\0');
        commandSeen = true;
        buf = buf.subarray(end + 1);
      }
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len === 0) {
          got.push(body);
          const reply = answer ? answer(body) : body.includes('EVIL') ? 'stream: Fake.Evil FOUND' : 'stream: OK';
          if (reply !== null) socket.end(`${reply}\0`);
          return;
        }
        if (buf.length < 4 + len) return;
        body = Buffer.concat([body, buf.subarray(4, 4 + len)]);
        buf = buf.subarray(4 + len);
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as AddressInfo).port, got })),
  );
}

describe('ClamAV client (D6 malware scan)', () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

  it('reads clamd verdicts', () => {
    expect(verdictOf('stream: OK\0')).toEqual({ clean: true });
    expect(verdictOf('stream: Win.Test.EICAR_HDB-1 FOUND\0')).toEqual({
      clean: false,
      signature: 'Win.Test.EICAR_HDB-1',
    });
    expect(() => verdictOf('INSTREAM size limit exceeded. ERROR\0')).toThrow(/no verdict/);
    expect(() => verdictOf('')).toThrow(/no verdict/);
  });

  it('accepts only tcp://host:port', () => {
    expect(parseClamavUrl('tcp://clamav:3310')).toEqual({ host: 'clamav', port: 3310 });
    expect(() => parseClamavUrl('http://clamav:3310')).toThrow();
    expect(() => parseClamavUrl('tcp://clamav')).toThrow();
  });

  it('streams the bytes in chunks and returns clean or infected', async () => {
    const fake = await fakeClamd();
    server = fake.server;
    const scanner = new ClamavScanner('127.0.0.1', fake.port);
    const big = Buffer.alloc(200 * 1024, 7);
    expect(await scanner.scan(big)).toEqual({ clean: true });
    expect(fake.got[0]?.equals(big)).toBe(true);
    expect(await scanner.scan(Buffer.from('xx EVIL xx'))).toEqual({ clean: false, signature: 'Fake.Evil' });
  });

  it('fails when clamd gives no verdict, does not answer or cannot be reached', async () => {
    const fake = await fakeClamd((bytes) => (bytes.length ? 'INSTREAM size limit exceeded. ERROR' : null));
    server = fake.server;
    await expect(new ClamavScanner('127.0.0.1', fake.port).scan(Buffer.from('a'))).rejects.toThrow(/no verdict/);
    await expect(new ClamavScanner('127.0.0.1', fake.port, 200).scan(Buffer.alloc(0))).rejects.toThrow(/timed out/);
    const closed = await fakeClamd();
    await new Promise<void>((done) => closed.server.close(() => done()));
    await expect(new ClamavScanner('127.0.0.1', closed.port).scan(Buffer.from('a'))).rejects.toThrow();
  });
});
