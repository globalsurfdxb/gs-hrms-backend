import { isImage, requiredDocuments, slotOf, slotsFor, slotsNotIn } from './documents.js';

/* Onboarding documents (O3) and D10 (warning only). The lists match the frontend's docList / REQUIRED_DOCS. */
describe('onboarding documents', () => {
  const requiredNames = (template: 'UAE' | 'INDIA') => [
    ...new Set(
      slotsFor(template)
        .filter((s) => s.required)
        .map((s) => s.document),
    ),
  ];

  it('lists the frontend required documents per location', () => {
    expect(requiredNames('UAE')).toEqual([
      'Passport Copy',
      'Signed Company Offer Letter',
      'Attested Educational Certificate',
      'Labour Card',
      'Residence Visa',
      'Emirates ID',
      'Signed NDA',
      'UAE Driving Licence',
      'Medical Insurance E-Card',
      'Passport Size Photo',
    ]);
    expect(requiredNames('INDIA')).toEqual([
      'Signed Company Offer Letter',
      'Highest Educational Certificate',
      'PAN Card',
      'Aadhaar Card',
      'Passbook / Bank Statement',
      'Signed NDA',
      'Signed Employment Contract',
      'Passport Size Photo',
    ]);
  });

  it('has unique, URL-safe slot keys', () => {
    for (const t of ['UAE', 'INDIA'] as const) {
      const keys = slotsFor(t).map((s) => s.slot);
      expect(new Set(keys).size).toBe(keys.length);
      for (const k of keys) expect(k).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      for (const k of keys) expect(k.length).toBeLessThanOrEqual(40);
    }
  });

  it('guards identity documents with Identity & bank and pay documents with Salary', () => {
    expect(slotOf('UAE', 'emirates-id')?.needs).toBe('identityBank');
    expect(slotOf('INDIA', 'aadhaar-back')?.needs).toBe('identityBank');
    expect(slotOf('INDIA', 'bank-statement')?.needs).toBe('identityBank');
    expect(slotOf('UAE', 'offer-letter')?.needs).toBe('salary');
    expect(slotOf('INDIA', 'employment-contract')?.needs).toBe('salary');
    expect(slotOf('UAE', 'nda')?.needs).toBeNull();
    expect(slotOf('UAE', 'pan-card')).toBeUndefined();
    expect(slotOf('INDIA', 'emirates-id')).toBeUndefined();
  });

  it('D10: counts a required document once, complete only with both sides', () => {
    const none = requiredDocuments('UAE', new Set());
    expect(none).toEqual({ total: 10, uploaded: 0, missing: requiredNames('UAE') });

    const oneSide = requiredDocuments('INDIA', new Set(['aadhaar-front', 'nda']));
    expect(oneSide.uploaded).toBe(1);
    expect(oneSide.missing).toContain('Aadhaar Card');
    expect(oneSide.missing).not.toContain('Signed NDA');

    const bothSides = requiredDocuments('INDIA', new Set(['aadhaar-front', 'aadhaar-back']));
    expect(bothSides.missing).not.toContain('Aadhaar Card');

    const optionalOnly = requiredDocuments('INDIA', new Set(['passport-front', 'kpi', 'casual-photo-1']));
    expect(optionalOnly).toMatchObject({ total: 8, uploaded: 0 });

    const all = requiredDocuments('UAE', new Set(slotsFor('UAE').map((s) => s.slot)));
    expect(all).toEqual({ total: 10, uploaded: 10, missing: [] });
  });

  it('a new work location keeps the slots its list also has', () => {
    expect(slotsNotIn('INDIA', ['passport-front', 'emirates-id', 'nda', 'labour-card'])).toEqual([
      'emirates-id',
      'labour-card',
    ]);
    expect(slotsNotIn('UAE', ['passport-back', 'offer-letter', 'casual-photo-2'])).toEqual([]);
  });

  it('photos are PNG or JPG', () => {
    expect(slotOf('UAE', 'passport-photo')?.imageOnly).toBe(true);
    expect(slotOf('UAE', 'passport-front')?.imageOnly).toBe(false);
    expect(isImage('image/png')).toBe(true);
    expect(isImage('image/jpeg')).toBe(true);
    expect(isImage('application/pdf')).toBe(false);
  });
});
