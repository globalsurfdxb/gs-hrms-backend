import { slotsFor } from './documents.js';
import { autoFill, preOfferNeeds, slotGuards, verifiedFileIds, type PreOfferItem } from './pre-offer.js';

const pdf = (fileId: string) => ({ fileId, contentType: 'application/pdf' });

describe('Q19 pre-offer documents reused in onboarding', () => {
  it('fills a mapped slot from a verified item with exactly one file', () => {
    const items: PreOfferItem[] = [
      { key: 'passport', verified: true, files: [pdf('p')] },
      { key: 'education', verified: true, files: [pdf('e1'), pdf('e2')] }, // two files: HR picks
      { key: 'experience', verified: true, files: [pdf('x')] }, // no slot
      { key: 'visa', verified: true, files: [pdf('v')] }, // visa or Emirates ID: HR picks
      { key: 'payslips', verified: false, files: [pdf('s')] },
    ];
    expect(autoFill(slotsFor('UAE'), items)).toEqual([{ slot: 'passport-front', fileId: 'p' }]);
  });

  it('only uses slots the location has (PAN and Aadhaar in India)', () => {
    const items: PreOfferItem[] = [
      { key: 'pan', verified: true, files: [pdf('pan')] },
      { key: 'aadhaar', verified: true, files: [pdf('a')] },
      { key: 'education', verified: true, files: [pdf('e')] },
    ];
    expect(autoFill(slotsFor('INDIA'), items)).toEqual([
      { slot: 'pan-card', fileId: 'pan' },
      { slot: 'aadhaar-front', fileId: 'a' },
      { slot: 'education-certificate', fileId: 'e' },
    ]);
    expect(autoFill(slotsFor('UAE'), items)).toEqual([{ slot: 'education-certificate', fileId: 'e' }]);
  });

  it('gives every verified file to the employee; identity items need Identity & bank, payslips Salary', () => {
    expect(
      verifiedFileIds([
        { key: 'passport', verified: true, files: [pdf('p')] },
        { key: 'payslips', verified: false, files: [pdf('s')] },
        { key: 'education', verified: true, files: [pdf('e1'), pdf('e2')] },
      ]),
    ).toEqual(['p', 'e1', 'e2']);
    expect(preOfferNeeds('aadhaar')).toBe('identityBank');
    expect(preOfferNeeds('payslips')).toBe('salary');
    expect(preOfferNeeds('education')).toBeNull();
  });
});

describe('Q19 a reused file keeps its protection', () => {
  it('goes only into a slot guarded by the same permission', () => {
    expect(slotGuards('identityBank', 'identityBank')).toBe(true);
    expect(slotGuards('identityBank', null)).toBe(false);
    expect(slotGuards('salary', 'identityBank')).toBe(false);
    expect(slotGuards(null, 'salary')).toBe(true);
  });
});
