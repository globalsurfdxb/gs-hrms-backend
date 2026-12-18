import {
  assertCanAnswerByLink,
  linkState,
  MAX_SIGNATURE_BYTES,
  nameProblem,
  SIGNATURE_METHODS,
  signaturePng,
  signedEvent,
  signedCopyOpen,
  withSignature,
} from './offer-link.js';

/** A real 1×1 PNG. */
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const dataUrl = (b64: string) => `data:image/png;base64,${b64}`;

/** A PNG header claiming the given size (enough for the header check). */
function pngOf(width: number, height: number, extra = 0): string {
  const b = Buffer.alloc(33 + extra);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b.toString('base64');
}

describe('BR-HIR-014 what the candidate’s link shows', () => {
  it('is open while sent and not past the expiry day (location timezone), then expired', () => {
    expect(linkState('SENT', '2026-12-10', '2026-12-10')).toBe('OPEN');
    expect(linkState('SENT', '2026-12-10', '2026-12-11')).toBe('EXPIRED');
    // BR-HIR-050: once marked EXPIRED the link still says so (not "not found").
    expect(linkState('EXPIRED', '2026-12-10', '2026-12-11')).toBe('EXPIRED');
  });

  it('shows the outcome once answered; a draft has no link', () => {
    expect(linkState('ACCEPTED', '2026-12-10', '2027-01-01')).toBe('ACCEPTED');
    expect(linkState('DECLINED', '2026-12-10', '2026-12-01')).toBe('DECLINED');
    expect(linkState('DRAFT', '2026-12-10', '2026-12-01')).toBeNull();
  });

  it('answers only an open offer whose letter was downloaded', () => {
    expect(() => assertCanAnswerByLink('OPEN', true)).not.toThrow();
    expect(() => assertCanAnswerByLink('OPEN', false)).toThrow(
      expect.objectContaining({ code: 'offer_link.download_first' }),
    );
    expect(() => assertCanAnswerByLink('EXPIRED', true)).toThrow(
      expect.objectContaining({ code: 'offer_link.expired' }),
    );
    expect(() => assertCanAnswerByLink('ACCEPTED', true)).toThrow(
      expect.objectContaining({ code: 'offer_link.answered', status: 409 }),
    );
  });
});

describe('BR-HIR-014 the typed name', () => {
  it('accepts the name on file, case, accents, dots, hyphens and spacing aside', () => {
    expect(nameProblem('hamza  farouk', 'Hamza Farouk')).toBe('');
    expect(nameProblem('Zoe Muller', 'Zoë Müller')).toBe('');
    expect(nameProblem('Anne-Marie O’Neil', 'Anne Marie O Neil')).toBe('');
  });

  it('explains what is wrong, in words for the candidate', () => {
    expect(nameProblem('  ', 'Hamza Farouk')).toBe('Type your full name to accept.');
    expect(nameProblem('Hamza 2', 'Hamza Farouk')).toMatch(/letters only/);
    expect(nameProblem('Hamza', 'Hamza Farouk')).toMatch(/first and last name/);
    expect(nameProblem('Hamza Faruk', 'Hamza Farouk')).toBe(
      'Enter your name exactly as it appears on the offer: Hamza Farouk.',
    );
  });

  it('a single name on file needs only that name', () => {
    expect(nameProblem('Harsha', 'Harsha')).toBe('');
  });
});

describe('BR-HIR-014 the signature image', () => {
  it('takes a real PNG data URL and returns its bytes', () => {
    const png = signaturePng(dataUrl(PNG_1X1));
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
  });

  it.each([
    ['not a data URL', 'https://evil.example/x.png'],
    ['another image type', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='],
    ['not a PNG inside', dataUrl(Buffer.from('<script>alert(1)</script>xxxxxxxxxxxxxxxxxxxxxxxxx').toString('base64'))],
    ['zero width', dataUrl(pngOf(0, 10))],
    ['too wide', dataUrl(pngOf(5000, 10))],
  ])('refuses %s', (_why, value) => {
    expect(() => signaturePng(value)).toThrow(expect.objectContaining({ code: 'offer_link.signature_invalid' }));
  });

  it('refuses one that is too large (413)', () => {
    expect(() => signaturePng(dataUrl(pngOf(100, 100, MAX_SIGNATURE_BYTES)))).toThrow(
      expect.objectContaining({ code: 'offer_link.signature_too_large', status: 413 }),
    );
  });

  it('says in the history how the candidate signed: drawn, typed or uploaded', () => {
    expect(SIGNATURE_METHODS).toEqual(['DRAWN', 'TYPED', 'UPLOADED']);
    expect(signedEvent('Priya Nair', 'DRAWN')).toBe(
      'Accepted and e-signed by the candidate (Priya Nair, drawn signature)',
    );
    expect(signedEvent('Priya Nair', 'TYPED')).toBe(
      'Accepted and e-signed by the candidate (Priya Nair, typed signature)',
    );
    expect(signedEvent('Priya Nair', 'UPLOADED')).toBe(
      'Accepted and e-signed by the candidate (Priya Nair, uploaded signature image)',
    );
  });
});

describe('BR-HIR-034 the signed copy', () => {
  it('is open after a signed acceptance until the joining date', () => {
    expect(signedCopyOpen('ACCEPTED', true, '2027-01-04', '2027-01-04')).toBe(true);
    expect(signedCopyOpen('ACCEPTED', true, '2027-01-04', '2027-01-05')).toBe(false);
    expect(signedCopyOpen('ACCEPTED', false, '2027-01-04', '2026-12-04')).toBe(false);
    expect(signedCopyOpen('DECLINED', true, '2027-01-04', '2026-12-04')).toBe(false);
  });

  it('adds the signature block under the letter, the name escaped', () => {
    const png = Buffer.from(PNG_1X1, 'base64');
    const html = withSignature('<p>Letter</p>', { png, name: 'A <b>', day: '2026-12-03', time: '14:05' });
    expect(html).toMatch(/^<p>Letter<\/p><div class="sigblock">/);
    expect(html).toContain(`src="data:image/png;base64,${PNG_1X1}"`);
    expect(html).toContain('A &lt;b&gt;');
    expect(html).toContain('3 December 2026, 14:05');
  });
});
