import {
  defaultSettings,
  LETTER_FIELDS,
  letterheadFor,
  letterPdfParts,
  letterPreviewDocument,
  resolveTemplate,
  sampleContext,
  unknownFields,
} from './letter-document.js';
import { BUILT_IN_LETTERS, letterValues, renderLetter } from './offer-letter.js';
import { missingFields } from './offer.rules.js';

const company = { id: 'c1', html: '<p>Company {{job.title}}</p>' };
const location = { id: 'l1', html: '<p>Location {{job.title}}</p>' };

describe('BR-HIR-029 which template a letter uses', () => {
  it('uses the company’s own template when the location keeps letters per company', () => {
    expect(resolveTemplate('UAE', true, company, location)).toMatchObject({
      source: 'COMPANY',
      key: 'TEMPLATE:c1',
      templateId: 'c1',
    });
  });

  it('falls back to the location’s template, then the built-in letter of the country', () => {
    expect(resolveTemplate('UAE', true, null, location).source).toBe('LOCATION');
    expect(resolveTemplate('INDIA', false, null, null)).toEqual({
      html: BUILT_IN_LETTERS.INDIA,
      key: 'BUILT_IN:INDIA',
      templateId: null,
      source: 'BUILT_IN',
    });
  });

  it('ignores company templates while "per company" is off — nothing is deleted', () => {
    expect(resolveTemplate('UAE', false, company, location).source).toBe('LOCATION');
    expect(resolveTemplate('UAE', false, company, null).source).toBe('BUILT_IN');
  });

  it('treats a reset version (no HTML) as no template', () => {
    expect(resolveTemplate('UAE', true, { id: 'c2', html: null }, location).source).toBe('LOCATION');
    expect(resolveTemplate('UAE', true, null, { id: 'l2', html: null }).source).toBe('BUILT_IN');
  });
});

describe('BR-HIR-030 merge fields in a template', () => {
  it('lists fields the system cannot fill, once each', () => {
    expect(unknownFields('{{candidate.firstName}} {{ salary.words }} {{salary.words}} {{x}}')).toEqual([
      'salary.words',
      'x',
    ]);
  });

  it('knows every field the built-in letters use', () => {
    expect(unknownFields(BUILT_IN_LETTERS.UAE)).toEqual([]);
    expect(unknownFields(BUILT_IN_LETTERS.INDIA)).toEqual([]);
    expect(LETTER_FIELDS).toHaveLength(24);
  });
});

describe('letter settings and letterhead (G)', () => {
  it('defaults: Dubai keeps letters per company; India prints the Kochi office footer', () => {
    expect(defaultSettings('UAE', 'Dubai')).toMatchObject({
      perCompany: true,
      legalEntity: 'Global Surf IT LLC',
      footer: '',
    });
    expect(defaultSettings('INDIA', 'Kochi').perCompany).toBe(false);
    expect(defaultSettings('INDIA', 'Kochi').footer).toContain('Infopark');
  });

  it('the parent company prints the legal entity; another company its own name', () => {
    const s = defaultSettings('UAE', 'Dubai');
    expect(letterheadFor(s, { name: 'GS IT', isParent: true })).toEqual({
      entityName: 'Global Surf IT LLC',
      footerLines: ['Global Surf IT LLC'],
    });
    expect(letterheadFor(s, { name: 'GS AV', isParent: false }).footerLines).toEqual(['GS AV']);
    expect(letterheadFor({ ...s, footer: ' Line 1 \n\n Line 2 ' }, { name: 'GS AV', isParent: false })).toMatchObject({
      footerLines: ['Line 1', 'Line 2'],
    });
  });

  it('escapes the footer and title — they are typed by HR', () => {
    const h = letterheadFor(
      { ...defaultSettings('UAE', 'Dubai'), footer: '<script>x</script>' },
      {
        name: 'A&B',
        isParent: false,
      },
    );
    const parts = letterPdfParts('<p>Body</p>', h, 'T<1>');
    expect(parts.footerHtml).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(parts.html).toContain('<title>T&lt;1&gt;</title>');
    expect(parts.headerHtml).toContain('alt="A&amp;B"');
    expect(letterPreviewDocument('<p>Body</p>', h, 'T')).not.toContain('<script>');
  });

  it('the logo is an inline image — nothing is fetched', () => {
    const h = letterheadFor(defaultSettings('UAE', 'Dubai'), { name: 'GS IT', isParent: true });
    expect(letterPdfParts('', h, 'T').headerHtml).toMatch(/src="data:image\/svg\+xml;base64,/);
  });
});

describe('template preview with sample values', () => {
  it.each(['UAE', 'INDIA'] as const)('fills every field of the %s built-in letter', (country) => {
    const c = sampleContext(
      country,
      { name: 'Muneer', title: 'GM' },
      { name: 'GS IT', shortCode: 'GSIT' },
      '2026-12-03',
    );
    const body = renderLetter(BUILT_IN_LETTERS[country], letterValues({ ...c, legalEntity: 'My Entity' }));
    expect(missingFields(body)).toEqual([]);
    if (country === 'UAE') expect(body).toContain('My Entity');
  });
});
