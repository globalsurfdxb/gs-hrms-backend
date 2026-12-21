import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../src/config/env.js';
import { JobsService } from '../../src/core/jobs/jobs.service.js';
import { MailService } from '../../src/core/mail/mail.service.js';

/* Platform foundations for hiring step 8a: a real message through SMTP to Mailpit, and a real pg-boss job. Needs the
   docker-compose services (or the CI containers): Mailpit on 1025 / 8025 and PostgreSQL. The rest of the e2e suite runs
   jobs inline (JOBS_MODE=inline in test/setup-env.ts); this spec starts pg-boss itself. */

const config = (env: Partial<Env>) => ({ get: (k: keyof Env) => env[k] }) as unknown as ConfigService<Env, true>;
const MAILPIT = process.env['MAILPIT_API'] ?? 'http://localhost:8025';

async function until<T>(probe: () => Promise<T | undefined>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 200));
  }
}

describe.skipIf(!process.env['SMTP_URL'])('core/mail (SMTP → Mailpit)', () => {
  it('sends one message with a safe subject, a text part and our reference header', async () => {
    const mail = new MailService(config({ SMTP_URL: process.env['SMTP_URL'] }));
    const tag = randomUUID();
    const sent = await mail.send({
      from: { name: 'GS Talent', address: 'careers@globalsurf.example' },
      to: [{ name: 'Priya Nair', address: `priya.${tag}@example.com` }],
      subject: `Offer ${tag}\r\nBcc: attacker@example.com`,
      html: `<p>Dear Priya,</p><p><a href="https://hrms.example.com/x">Open</a></p>`,
      reference: `msg-${tag}`,
    });
    expect(sent.providerId).toBeTruthy();

    const found = await until(async () => {
      const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(tag)}`);
      const body = (await r.json()) as { messages: { ID: string; Subject: string; Bcc: unknown[] }[] };
      return body.messages[0];
    });
    expect(found.Subject).toBe(`Offer ${tag} Bcc: attacker@example.com`);
    expect(found.Bcc ?? []).toEqual([]);
    const full = (await (await fetch(`${MAILPIT}/api/v1/message/${found.ID}`)).json()) as { Text: string };
    expect(full.Text).toContain('Open (https://hrms.example.com/x)');
    const headers = (await (await fetch(`${MAILPIT}/api/v1/message/${found.ID}/headers`)).json()) as Record<
      string,
      string[]
    >;
    expect(headers['X-Hrms-Reference'] ?? headers['X-HRMS-Reference']).toEqual([`msg-${tag}`]);
  });
});

describe('core/jobs (pg-boss)', () => {
  it('runs a registered job once per key, and starts again on an existing queue', async () => {
    // Workers ask every second here (the app's default is 30 s), so the test does not wait.
    const env = { DATABASE_URL: process.env['DATABASE_URL'], JOBS_MODE: 'pgboss' as const, JOBS_POLL_SECONDS: 1 };
    const queue = `test.e2e-${randomUUID().slice(0, 8)}`;
    const seen: string[] = [];
    const jobs = new JobsService(config(env));
    jobs.register<{ id: string }>(queue, async (d) => {
      seen.push(d.id);
    });
    await jobs.onApplicationBootstrap();
    try {
      await jobs.send(queue, { id: 'a' }, { key: 'same' });
      await jobs.send(queue, { id: 'b' }, { key: 'other' });
      await until(async () => (seen.length >= 2 ? true : undefined));
      expect(seen.sort()).toEqual(['a', 'b']);
    } finally {
      await jobs.onApplicationShutdown();
    }

    // A second app instance (a restart, or a second server) creates the same queue again without error.
    const again = new JobsService(config(env));
    again.register(queue, async () => {});
    await again.onApplicationBootstrap();
    await again.onApplicationShutdown();
  });

  it('inline mode runs the handler inside send and swallows its error (as a retried job would)', async () => {
    const jobs = new JobsService(config({ JOBS_MODE: 'inline' }));
    const ran: number[] = [];
    jobs.register<{ n: number }>('test.inline', async (d) => {
      ran.push(d.n);
      throw new Error('boom');
    });
    await jobs.send('test.inline', { n: 1 });
    expect(ran).toEqual([1]);
    await expect(jobs.send('test.unknown', {})).rejects.toThrow(/not registered/);
  });
});
