import {
  afterLocationChange,
  assertDiscardable,
  assertEditable,
  mergeDetails,
  mergeSecrets,
  nameOf,
  progressOf,
  type IdentitySection,
} from './onboarding-draft.js';
import { localDigits, prefillDraft, salaryFromOffer } from './prefill.js';

const seal = (s: string) => `sealed(${s})`;

describe('BR-ONB-017 draft secrets: sealed, kept when left out, cleared with ""', () => {
  it('keeps a secret the client left out, replaces a new one, clears an empty one', () => {
    const stored: IdentitySection = { passportNumber: 'sealed(OLD123)', pan: 'sealed(ABCDE1234F)', panName: 'Old' };
    const merged = mergeSecrets(
      stored,
      { panName: 'New', pan: '', aadhaar: '1234 5678 9012' },
      ['passportNumber', 'emiratesId', 'aadhaar', 'pan'],
      seal,
    );
    expect(merged).toEqual({ panName: 'New', passportNumber: 'sealed(OLD123)', aadhaar: 'sealed(123456789012)' });
  });

  it('upper-cases and strips spaces from passport and PAN before sealing', () => {
    expect(mergeSecrets({}, { pan: 'abcde 1234f' }, ['pan'], seal)).toEqual({ pan: 'sealed(ABCDE1234F)' });
  });

  it('documents details are secrets too', () => {
    expect(mergeDetails({ Passport: 'sealed(a)', Aadhaar: 'sealed(b)' }, { Aadhaar: '', PAN: ' x ' }, seal)).toEqual({
      Passport: 'sealed(a)',
      PAN: 'sealed(x)',
    });
  });

  it('a document named __proto__ is an ordinary key, never the prototype', () => {
    const incoming = JSON.parse('{"__proto__": "x"}') as Record<string, string>;
    const out = mergeDetails({}, incoming, seal);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('onboarding case rules', () => {
  it('only a draft or a sent-back case is saved; only a draft is discarded (D14)', () => {
    expect(() => assertEditable('DRAFT')).not.toThrow();
    expect(() => assertEditable('SENT_BACK')).not.toThrow();
    expect(() => assertEditable('PENDING_APPROVAL')).toThrow(/no longer be changed/);
    expect(() => assertDiscardable('SENT_BACK')).toThrow(/Offboarding/);
  });

  it('builds the India name from its parts; progress is the furthest step', () => {
    expect(nameOf({ firstName: 'Rahul', lastName: 'Pillai', fullName: 'x' }, 'INDIA')).toBe('Rahul Pillai');
    expect(nameOf({ fullName: '  Zayd   Rahman ' }, 'UAE')).toBe('Zayd Rahman');
    expect(progressOf(4)).toBe(40);
  });

  it('a new work location keeps what does not depend on it', () => {
    const d = afterLocationChange({
      personal: { fullName: 'A', personalMobile: '501234567', gender: 'Male' },
      employment: { companyId: 'c', workEmail: 'a@gs-it.ae' },
      identity: { passportNumber: 'sealed', emiratesId: 'sealed' },
      bank: { bankName: 'ENBD', accountNumber: 'sealed' },
      salary: { earnings: [{ label: 'Basic Salary', amount: '1' }], deductions: [], pfFullWage: false },
    });
    expect(d).toEqual({
      personal: { fullName: 'A', gender: 'Male' },
      employment: { workEmail: 'a@gs-it.ae' },
      identity: { passportNumber: 'sealed' },
      bank: { bankName: 'ENBD' },
    });
  });
});

describe('BR-ONB-016 prefill from an accepted offer', () => {
  const offer = {
    currency: 'AED',
    joiningDate: '2027-01-10',
    companyId: 'co',
    departmentId: 'dep',
    designationId: 'des',
    hiringManagerId: 'hm',
    employmentType: 'CONTRACT' as const,
    candidate: { name: 'Priya  Nair', email: 'Priya@Example.com', phone: '+971 50 123 4567', experienceYears: '4.5' },
    lines: [
      { label: 'Basic', amount: '9000.00' },
      { label: 'Housing', amount: '3000.00' },
      { label: 'Phone', amount: '200.00' },
    ],
  };

  it('fills personal, employment, experience and salary', () => {
    const d = prefillDraft(offer, { template: 'UAE', phoneCode: '+971', phoneDigits: 9 });
    expect(d.personal).toEqual({
      fullName: 'Priya Nair',
      personalEmail: 'priya@example.com',
      personalMobile: '501234567',
    });
    expect(d.employment).toMatchObject({ managerId: 'hm', employmentType: 'Contract', joiningDate: '2027-01-10' });
    expect(d.experience?.totalExperience).toBe('4.5 years');
    expect(d.salary?.earnings).toEqual([
      { label: 'Basic Salary', amount: '9000.00' },
      { label: 'Accommodation Allowance', amount: '3000.00' },
    ]);
    expect(d.salary?.unmapped).toEqual([{ label: 'Phone', amount: '200.00' }]);
  });

  it('India: yearly offer lines become monthly; names split', () => {
    expect(salaryFromOffer('INDIA', 'INR', [{ label: 'Special Allowance', amount: '120000' }]).earnings).toEqual([
      { label: 'Fixed Allowance', amount: '10000.00' },
    ]);
    const d = prefillDraft(
      { ...offer, currency: 'INR', lines: [] },
      { template: 'INDIA', phoneCode: '+91', phoneDigits: 10 },
    );
    expect(d.personal).toMatchObject({ firstName: 'Priya', lastName: 'Nair' });
  });

  it('local phone digits drop the country code and a leading 0', () => {
    expect(localDigits('+91 98765 43210', '+91', 10)).toBe('9876543210');
    expect(localDigits('050 123 4567', '+971', 9)).toBe('501234567');
  });
});
