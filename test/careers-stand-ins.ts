import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer, type AddressInfo, type Server } from 'node:net';

/* Stand-ins for the careers apply form's outside services (job distribution B2): ClamAV (clamd over TCP) and
   Cloudflare Turnstile's siteverify. Start them before the app; point CLAMAV_URL, TURNSTILE_SECRET_KEY and
   TURNSTILE_VERIFY_URL at them (`careersEnv`). */

/** clamd: FOUND when the streamed bytes hold "EVIL", otherwise OK. */
export function fakeClamd(): Promise<Server> {
  const server = createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('data', (data: Buffer) => {
      buf = Buffer.concat([buf, data]);
      if (buf.subarray(buf.length - 4).readUInt32BE(0) !== 0) return;
      socket.end(buf.includes('EVIL') ? 'stream: Fake.Evil FOUND\0' : 'stream: OK\0');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** siteverify: success only for the token "good" sent with the secret "test-secret". */
export function fakeTurnstile(): Promise<HttpServer> {
  const server = createHttpServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const form = new URLSearchParams(body);
      const success = form.get('secret') === 'test-secret' && form.get('response') === 'good';
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const port = (s: Server | HttpServer) => (s.address() as AddressInfo).port;

/** Starts both and sets the environment the app reads; `stop` closes them and clears it. */
export async function careersStandIns() {
  const clamd = await fakeClamd();
  const turnstile = await fakeTurnstile();
  process.env['CLAMAV_URL'] = `tcp://127.0.0.1:${port(clamd)}`;
  process.env['TURNSTILE_SECRET_KEY'] = 'test-secret';
  process.env['TURNSTILE_VERIFY_URL'] = `http://127.0.0.1:${port(turnstile)}/siteverify`;
  return {
    async stop() {
      for (const key of ['CLAMAV_URL', 'TURNSTILE_SECRET_KEY', 'TURNSTILE_VERIFY_URL']) delete process.env[key];
      await new Promise<void>((done) => clamd.close(() => done()));
      await new Promise<void>((done) => turnstile.close(() => done()));
    },
  };
}
