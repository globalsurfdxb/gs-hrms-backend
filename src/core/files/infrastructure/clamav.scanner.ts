import { connect } from 'node:net';

/* ClamAV (clamd) over TCP, the INSTREAM command (docs/files.md "Malware scan"): the bytes are sent in chunks, each
   with a 4-byte big-endian length, then a zero length; clamd answers one line ending in NUL:
     "stream: OK"                     — clean
     "stream: <signature> FOUND"      — infected
     "INSTREAM size limit exceeded…"  /  "… ERROR"  — no answer about the file (retried by the job)
   Nothing but the bytes leaves the backend: no file name, owner or purpose. */

export type ScanVerdict = { clean: true } | { clean: false; signature: string };

export interface MalwareScanner {
  scan(bytes: Buffer): Promise<ScanVerdict>;
}

const CHUNK = 64 * 1024;
const TIMEOUT_MS = 60_000;
/** clamd's answer is one short line; anything longer is not clamd. */
const MAX_REPLY = 1024;

/** `tcp://host:port` (CLAMAV_URL). */
export function parseClamavUrl(url: string): { host: string; port: number } {
  const u = new URL(url);
  if (u.protocol !== 'tcp:' || !u.hostname || !u.port) throw new Error('CLAMAV_URL must look like tcp://host:3310');
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) };
}

/** Reads clamd's reply line: a verdict, or an error for anything that is not one. */
export function verdictOf(reply: string): ScanVerdict {
  const line = reply.replace(/\0/g, '').trim();
  if (line === 'stream: OK') return { clean: true };
  const found = /^stream: (.+) FOUND$/.exec(line);
  if (found?.[1]) return { clean: false, signature: found[1].slice(0, 200) };
  throw new Error(`ClamAV gave no verdict (${line.slice(0, 80) || 'empty reply'})`);
}

export class ClamavScanner implements MalwareScanner {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = TIMEOUT_MS,
  ) {}

  scan(bytes: Buffer): Promise<ScanVerdict> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      let size = 0;
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        fn();
      };
      socket.setTimeout(this.timeoutMs, () => finish(() => reject(new Error('ClamAV timed out'))));
      socket.on('error', (err) => finish(() => reject(err)));
      socket.on('data', (data: Buffer) => {
        chunks.push(data);
        size += data.length;
        if (size > MAX_REPLY) finish(() => reject(new Error('ClamAV reply too long')));
        else if (data.includes(0)) finish(() => settleReply());
      });
      socket.on('end', () => finish(() => settleReply()));
      const settleReply = () => {
        try {
          resolve(verdictOf(Buffer.concat(chunks).toString('utf8')));
        } catch (err) {
          reject(err as Error);
        }
      };
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        for (let at = 0; at < bytes.length; at += CHUNK) {
          const part = bytes.subarray(at, at + CHUNK);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          socket.write(len);
          socket.write(part);
        }
        socket.write(Buffer.alloc(4));
      });
    });
  }
}
