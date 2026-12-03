import { indiaBreakup, keralaPtHalfYear, keralaPtMonthly } from './india-breakup.js';
import { builtInLetter, escapeHtml, type LetterContext } from './offer-letter.js';
import { missingFields as missingFieldsOf } from './offer.rules.js';

describe('BR-HIR-016 India offer breakup', () => {
  it('works out EPF (capped), Kerala PT, employer PF and gratuity from the yearly lines', () => {
    const b = indiaBreakup([
      { label: 'Basic', amount: 360000 },
      { label: 'House Rent Allowance', amount: 144000 },
      { label: 'Special Allowance', amount: 120000 },
      { label: 'Other Allowance', amount: 96000 },
    ]);
    expect(b).toMatchObject({ basic: 30000, hra: 12000, other: 18000, gross: 60000 });
    expect(b.epf).toBe(1800); // 12% of 30,000 = 3,600, capped at 1,800
    expect(b.professionalTax).toBe(208.33); // 1,250 a half-year
    expect(b.takeHome).toBe(57991.67);
    expect(b.employerPf).toBe(1800);
    expect(b.gratuity).toBe(1442.31); // 30,000 × 15 / 26 / 12
    expect(b.ctc).toBe(63242.31);
  });

  it('EPF is 12% of Basic below the cap; PT follows the half-yearly slabs', () => {
    expect(indiaBreakup([{ label: 'Basic', amount: 120000 }]).epf).toBe(1200);
    expect(keralaPtHalfYear(11999)).toBe(0);
    expect(keralaPtHalfYear(12000)).toBe(320);
    expect(keralaPtHalfYear(125000)).toBe(1250);
    expect(keralaPtMonthly(5000)).toBe(600 / 6);
  });
});

describe('BR-HIR-017 built-in letter (D2)', () => {
  const ctx = (patch: Partial<LetterContext> = {}): LetterContext => ({
    country: 'UAE',
    offer: {
      code: 'OFF-0003',
      joiningDate: '2027-01-04',
      expiryDate: '2026-12-10',
      probationMonths: 6,
      currency: 'AED',
      total: '13000.00',
      lines: [
        { label: 'Basic', amount: '9000.00' },
        { label: 'Housing', amount: '2500.00' },
        { label: 'Transport', amount: '1500.00' },
      ],
    },
    candidateName: 'Priya <b>Nair</b>',
    job: { title: 'Network Engineer', department: 'Cloud & Infra', employmentType: 'FULL_TIME', description: 'A\nB' },
    company: { name: 'GS IT', shortCode: 'GSIT' },
    managerName: 'Dev Team Lead',
    recruiterName: 'TA Manager',
    signatory: { name: 'Signer', title: 'General Manager' },
    today: '2026-12-03',
    ...patch,
  });

  it('fills every field, escapes values and names the legal entity of the parent company', () => {
    const html = builtInLetter(ctx());
    expect(missingFieldsOf(html)).toEqual([]);
    expect(html).toContain('Dear Priya,');
    expect(html).toContain('3 December 2026');
    expect(html).toContain('AED 13,000 per month');
    expect(html).toContain('Global Surf IT LLC');
    expect(html).toContain('Cloud &amp; Infra');
    expect(html).not.toContain('<b>Nair</b>');
    expect(escapeHtml('<x>')).toBe('&lt;x&gt;');
  });

  it('another company prints its own name; India uses the letter of employment with the CTC table', () => {
    expect(builtInLetter(ctx({ company: { name: 'GS AV', shortCode: 'GSAV' } }))).toContain('<strong>GS AV</strong>');
    const india = builtInLetter(
      ctx({
        country: 'INDIA',
        offer: {
          ...ctx().offer,
          currency: 'INR',
          total: '720000.00',
          lines: [{ label: 'Basic', amount: '720000.00' }],
        },
      }),
    );
    expect(missingFieldsOf(india)).toEqual([]);
    expect(india).toContain('LETTER OF EMPLOYMENT');
    expect(india).toContain('TOTAL COST TO COMPANY (CTC)');
    expect(india).toContain('<ul><li>A</li><li>B</li></ul>');
  });
});
