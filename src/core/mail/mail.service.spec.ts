import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { headerSafe, MailService, textOf } from './mail.service.js';

const config = (env: Partial<Env>) => ({ get: (k: keyof Env) => env[k] }) as unknown as ConfigService<Env, true>;

describe('headerSafe', () => {
  it('removes line breaks so a value cannot add mail headers', () => {
    expect(headerSafe('Offer for Priya\r\nBcc: attacker@example.com')).toBe(
      'Offer for Priya Bcc: attacker@example.com',
    );
    expect(headerSafe('  x\ty  ')).toBe('x y');
    expect(headerSafe('a'.repeat(2000))).toHaveLength(998);
  });
});

describe('textOf', () => {
  it('turns a sanitised body into readable text with link addresses', () => {
    const html =
      '<p>Dear Priya,</p><p>Your offer is ready: <a href="https://hrms.example.com/offer/respond/abc">open it</a>.</p>' +
      '<ul><li>Role</li><li>Dates</li></ul><p>Tom &amp; Jerry &lt;HR&gt;<br>Global Surf</p>';
    expect(textOf(html)).toBe(
      'Dear Priya,\nYour offer is ready: open it (https://hrms.example.com/offer/respond/abc).\n' +
        '• Role\n• Dates\nTom & Jerry <HR>\nGlobal Surf',
    );
  });

  it('stays fast on crafted input (one linear pass)', () => {
    const crafted = '<a href="'.repeat(50_000) + ' \t'.repeat(100_000) + '<'.repeat(50_000);
    const started = performance.now();
    textOf(crafted);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('MailService', () => {
  it('reports "not configured" and refuses to send without SMTP_URL (503)', async () => {
    const mail = new MailService(config({}));
    expect(mail.configured).toBe(false);
    expect(mail.transport).toBe('NONE');
    await expect(
      mail.send({
        from: { address: 'hr@example.com' },
        to: [{ address: 'a@example.com' }],
        subject: 's',
        html: '<p>x</p>',
      }),
    ).rejects.toMatchObject({ code: 'mail.not_configured', status: 503 });
  });

  it('refuses a message without a recipient', async () => {
    const mail = new MailService(config({ SMTP_URL: 'smtp://localhost:1' }));
    await expect(
      mail.send({ from: { address: 'hr@example.com' }, to: [], subject: 's', html: '<p>x</p>' }),
    ).rejects.toMatchObject({ code: 'mail.no_recipient' });
  });
});
