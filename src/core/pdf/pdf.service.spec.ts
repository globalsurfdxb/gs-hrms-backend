import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { PdfService } from './pdf.service.js';

const config = (values: Partial<Record<keyof Env, string>>) =>
  ({ get: (key: keyof Env) => values[key] }) as unknown as ConfigService<Env, true>;

const sent = () => {
  const [url, init] = vi.mocked(fetch).mock.calls[0];
  return { url: String(url), headers: (init?.headers ?? {}) as Record<string, string> };
};

describe('PdfService (Gotenberg)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 })),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends no Authorization header to a converter without a password (internal or local)', async () => {
    const pdf = new PdfService(config({ GOTENBERG_URL: 'http://gotenberg:3000/' }));
    expect((await pdf.fromHtml({ html: '<p>x</p>' })).toString()).toBe('%PDF');
    expect(sent().url).toBe('http://gotenberg:3000/forms/chromium/convert/html');
    expect(sent().headers).toEqual({});
  });

  it('sends basic authentication when a username and password are set', async () => {
    const pdf = new PdfService(
      config({ GOTENBERG_URL: 'https://pdf.example.com', GOTENBERG_USERNAME: 'hrms', GOTENBERG_PASSWORD: 's3cret' }),
    );
    await pdf.fromHtml({ html: '<p>x</p>' });
    expect(sent().headers).toEqual({ Authorization: `Basic ${Buffer.from('hrms:s3cret').toString('base64')}` });
  });

  it('turns a refused password (401) into pdf.failed and never logs the credentials', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const pdf = new PdfService(
      config({ GOTENBERG_URL: 'https://pdf.example.com', GOTENBERG_USERNAME: 'hrms', GOTENBERG_PASSWORD: 's3cret' }),
    );
    await expect(pdf.fromHtml({ html: '<p>x</p>' })).rejects.toMatchObject({ code: 'pdf.failed' });
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toContain('401');
    expect(logged).not.toMatch(/s3cret|hrms|aHJtczpzM2NyZXQ/);
  });

  it('is unavailable without a converter address', async () => {
    const pdf = new PdfService(config({}));
    expect(pdf.available).toBe(false);
    await expect(pdf.fromHtml({ html: '<p>x</p>' })).rejects.toMatchObject({ code: 'pdf.unavailable' });
    expect(fetch).not.toHaveBeenCalled();
  });

  describe('warmUp (wakes a sleeping converter)', () => {
    const secured = {
      GOTENBERG_URL: 'https://pdf.example.com/',
      GOTENBERG_USERNAME: 'hrms',
      GOTENBERG_PASSWORD: 's3cret',
    };
    const flush = () => new Promise((r) => setTimeout(r, 0));

    it('sends one background health request with the password, at most once every 5 minutes', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const pdf = new PdfService(config(secured));
        expect(pdf.warmUp()).toBeUndefined();
        pdf.warmUp();
        await flush();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(sent().url).toBe('https://pdf.example.com/health');
        expect(sent().headers).toEqual({ Authorization: `Basic ${Buffer.from('hrms:s3cret').toString('base64')}` });
        vi.setSystemTime(Date.now() + 5 * 60_000);
        pdf.warmUp();
        expect(fetch).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('never throws when the converter cannot be reached, and tries again next time', async () => {
      vi.mocked(fetch).mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'TypeError' }));
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const pdf = new PdfService(config(secured));
      pdf.warmUp();
      await flush();
      expect(warn.mock.calls.flat().join(' ')).not.toMatch(/s3cret|hrms|aHJtczpzM2NyZXQ/);
      pdf.warmUp();
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('does nothing without a converter address', () => {
      new PdfService(config({})).warmUp();
      expect(fetch).not.toHaveBeenCalled();
    });

    it('a conversion that times out says the service is starting up, and wakes it', async () => {
      vi.mocked(fetch).mockRejectedValueOnce(Object.assign(new Error('t'), { name: 'TimeoutError' }));
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const pdf = new PdfService(config(secured));
      await expect(pdf.fromHtml({ html: '<p>x</p>' })).rejects.toMatchObject({
        code: 'pdf.unavailable',
        message: expect.stringContaining('starting up'),
      });
      expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe('https://pdf.example.com/health');
    });
  });
});
