import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { AppError } from '../../shared/errors/app-error.js';

/* HTML → PDF through Gotenberg (Chromium), docs/architecture.md "core/pdf". Used for offer letters (hiring step 6a).
   Security (docs/security.md): the caller sends a complete, already sanitised document; nothing is fetched from the
   network — images are inline `data:` URIs and the container runs Chromium with JavaScript off and an allow-list
   that only reaches the files Gotenberg writes itself (docker-compose.yml). Requests time out. A converter with a public
   address (a hosted web service) runs with basic authentication: GOTENBERG_USERNAME / GOTENBERG_PASSWORD are sent on
   every request and never logged. A converter that sleeps when idle (a free hosted service) is woken ahead of need:
   warmUp() sends a background health request when a screen that leads to a PDF opens. */

export interface PdfRequest {
  /** The full HTML document (body pages). */
  html: string;
  /** Repeated on every page (Chromium header template), optional. */
  headerHtml?: string;
  footerHtml?: string;
  /** Page margins in inches; default 1 top / 0.9 bottom when a header / footer is given. */
  marginTop?: number;
  marginBottom?: number;
}

const A4 = { width: '8.27', height: '11.69' };
const TIMEOUT_MS = 30_000;
/** A sleeping converter may take a minute to start; the wake-up waits that long, in the background. */
const WARM_TIMEOUT_MS = 90_000;
/** At most one wake-up per this interval (free hosted services sleep after about 15 minutes idle). */
const WARM_EVERY_MS = 5 * 60_000;

@Injectable()
export class PdfService {
  private readonly log = new Logger(PdfService.name);
  private lastWarm = 0;

  constructor(private readonly config: ConfigService<Env, true>) {}

  /** True when a PDF converter is configured (GOTENBERG_URL). */
  get available(): boolean {
    return !!this.config.get('GOTENBERG_URL', { infer: true });
  }

  /** Wake the converter in the background, so a PDF asked for a moment later does not wait for it to start. Never
      throws and never delays the caller; at most once every 5 minutes. Does nothing without a converter. */
  warmUp(): void {
    const base = this.config.get('GOTENBERG_URL', { infer: true });
    const now = Date.now();
    if (!base || now - this.lastWarm < WARM_EVERY_MS) return;
    this.lastWarm = now;
    fetch(`${base.replace(/\/$/, '')}/health`, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(WARM_TIMEOUT_MS),
    })
      .then((res) => {
        if (!res.ok) this.log.warn(`PDF converter wake-up answered ${res.status}`);
      })
      .catch((e: unknown) => {
        this.lastWarm = 0; // try again on the next screen that leads to a PDF
        this.log.warn(`PDF converter wake-up failed: ${(e as Error).name}`);
      });
  }

  async fromHtml(req: PdfRequest): Promise<Buffer> {
    const base = this.config.get('GOTENBERG_URL', { infer: true });
    if (!base) throw unavailable();
    const form = new FormData();
    form.append('files', new Blob([req.html], { type: 'text/html' }), 'index.html');
    if (req.headerHtml) form.append('files', new Blob([req.headerHtml], { type: 'text/html' }), 'header.html');
    if (req.footerHtml) form.append('files', new Blob([req.footerHtml], { type: 'text/html' }), 'footer.html');
    form.append('paperWidth', A4.width);
    form.append('paperHeight', A4.height);
    form.append('marginTop', String(req.marginTop ?? (req.headerHtml ? 1 : 0.6)));
    form.append('marginBottom', String(req.marginBottom ?? (req.footerHtml ? 0.9 : 0.6)));
    form.append('marginLeft', '0');
    form.append('marginRight', '0');
    form.append('printBackground', 'true');
    form.append('skipNetworkIdleEvent', 'true');
    form.append('failOnConsoleExceptions', 'false');

    let res: Response;
    try {
      res = await fetch(`${base.replace(/\/$/, '')}/forms/chromium/convert/html`, {
        method: 'POST',
        headers: this.authHeaders(),
        body: form,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      // No document content in the log — only that the converter could not be reached.
      this.log.warn(`PDF converter unreachable: ${(e as Error).name}`);
      this.lastWarm = 0;
      this.warmUp(); // a sleeping converter: wake it so the next try works
      throw (e as Error).name === 'TimeoutError' ? startingUp() : unavailable();
    }
    if (!res.ok) {
      // 401: the converter wants a password (GOTENBERG_USERNAME / GOTENBERG_PASSWORD missing or wrong).
      this.log.warn(`PDF converter answered ${res.status}`);
      throw new AppError('pdf.failed', 'The PDF could not be made. Try again in a moment.', 502);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  /** Basic authentication for Gotenberg, when configured (both are set together — config/env.ts). */
  private authHeaders(): Record<string, string> {
    const user = this.config.get('GOTENBERG_USERNAME', { infer: true });
    const password = this.config.get('GOTENBERG_PASSWORD', { infer: true });
    if (!user || !password) return {};
    return { Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` };
  }
}

const startingUp = () => new AppError('pdf.unavailable', 'The PDF service is starting up. Try again in a minute.', 503);
const unavailable = () => new AppError('pdf.unavailable', 'The PDF service is not available right now', 503);
