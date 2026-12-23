import {
  assertImportable,
  assertJoinerCanEdit,
  assertNewLinkAllowed,
  assertRevocable,
  checkDueDate,
  importedSections,
  importIntoDraft,
  isJoinerFile,
  joinerDocumentProblems,
  joinerProblems,
  joinerSlot,
  joinerSlots,
  joiningReadyList,
  lastDayOf,
  linkOpen,
  localDigits,
  withLocalPhones,
  type JoinerContext,
  type JoiningAnswers,
} from './joining-form.js';

/* The joiner's own form (O2). Rules named after their ids; the required set mirrors the frontend joining form (D7). */

const iban = (v: string) => v === 'AE070331234567890123456';
const UAE: JoinerContext = { template: 'UAE', phoneDigits: 9, phoneCode: '971', today: '2026-12-22', ibanOk: iban };
const INDIA: JoinerContext = { template: 'INDIA', phoneDigits: 10, phoneCode: '91', today: '2026-12-22', ibanOk: iban };

const uaeAnswers = (): JoiningAnswers => ({
  personal: {
    dob: '1995-04-12',
    gender: 'Female',
    nationality: 'India',
    personalMobile: '+971 50 123 4567',
    personalEmail: 'zara@example.com',
    currentAddress: 'Flat 12, Marina Tower, Dubai',
  },
  identity: { passportNumber: 'N1234567', passportExpiry: '2030-01-01' },
  bank: { bankName: 'Test Bank', accountName: 'Zara Test', accountNumber: 'AE07 0331 2345 6789 0123 456' },
  emergency: [
    { group: 'Local Emergency Contact (UAE)', name: 'Amina Test', relationship: 'Sister', mobile: '0559876543' },
  ],
  declared: true,
});

const indiaAnswers = (): JoiningAnswers => ({
  personal: {
    firstName: 'Rahul',
    lastName: 'Test',
    dob: '1996-02-01',
    gender: 'Male',
    nationality: 'India',
    personalMobile: '9876543210',
    personalEmail: 'rahul@example.com',
    currentAddress: '12 MG Road, Kochi',
  },
  identity: { aadhaarName: 'Rahul Test', aadhaar: '1234 5678 9012', panName: 'Rahul Test', pan: 'abcde1234f' },
  bank: {
    bankName: 'Test Bank',
    accountName: 'Rahul Test',
    accountNumber: '123456789012',
    branchCode: 'ABCD0123456',
    branchName: 'Kochi',
    pfEnrolled: 'No',
  },
  emergency: [{ group: 'Primary', name: 'Meera Test', relationship: 'Mother', mobile: '+91 98765 00000' }],
  declared: true,
});

describe('BR-ONB-004 due date and D9 last day', () => {
  it('the due date is today or later and not after the joining date', () => {
    expect(() => checkDueDate('2026-12-21', '2026-12-22', null)).toThrow(/today or later/);
    expect(() => checkDueDate('2027-01-11', '2026-12-22', '2027-01-10')).toThrow(/after the joining date/);
    expect(() => checkDueDate('2026-12-22', '2026-12-22', '2027-01-10')).not.toThrow();
    expect(() => checkDueDate('2027-06-01', '2026-12-22', null)).not.toThrow();
  });

  it('the link works until the due date + 7 days, at most the joining date', () => {
    expect(lastDayOf('2027-01-01', null)).toBe('2027-01-08');
    expect(lastDayOf('2027-01-01', '2027-01-20')).toBe('2027-01-08');
    expect(lastDayOf('2027-01-05', '2027-01-07')).toBe('2027-01-07');
    expect(lastDayOf('2027-01-07', '2027-01-07')).toBe('2027-01-07');
  });
});

describe('BR-ONB-024 the joining email’s list', () => {
  it('names what the form asks for in each country, one "- " line each, with the photo and the papers it takes', () => {
    const india = joiningReadyList('INDIA').split('\n');
    const uae = joiningReadyList('UAE').split('\n');
    expect([...india, ...uae].every((l) => l.startsWith('- '))).toBe(true);
    expect(india.join(' ')).toMatch(/PAN.*Aadhaar/);
    expect(india.join(' ')).toMatch(/IFSC/);
    expect(uae.join(' ')).toMatch(/IBAN/);
    expect(uae.join(' ')).not.toMatch(/PAN|Aadhaar|IFSC/);
    for (const list of [india, uae]) {
      expect(list.join(' ')).toMatch(/passport size photo/i);
      expect(list.join(' ')).toMatch(/PDF, JPG or PNG, up to 10 MB/);
    }
  });
});

describe('BR-ONB-025 the joiner’s papers', () => {
  it('the joiner fills their own papers in the case list — never pay documents or what HR prepares', () => {
    expect(joinerSlots('UAE').map((s) => s.slot)).toEqual([
      'passport-front',
      'passport-back',
      'education-certificate',
      'residence-visa',
      'emirates-id',
      'medical-insurance',
      'passport-photo',
      'casual-photo-1',
      'casual-photo-2',
    ]);
    expect(joinerSlots('INDIA').map((s) => s.slot)).toEqual([
      'passport-front',
      'passport-back',
      'education-certificate',
      'pan-card',
      'aadhaar-front',
      'aadhaar-back',
      'bank-statement',
      'insurance',
      'passport-photo',
      'casual-photo-1',
      'casual-photo-2',
    ]);
    for (const t of ['UAE', 'INDIA'] as const) {
      expect(joinerSlots(t).some((s) => s.needs === 'salary')).toBe(false);
      for (const k of ['offer-letter', 'nda', 'kpi', 'employment-contract', 'labour-card', 'driving-licence']) {
        expect(joinerSlot(t, k)).toBeUndefined();
      }
    }
    expect(joinerSlot('UAE', 'aadhaar-front')).toBeUndefined();
    expect(joinerSlot('UAE', 'passport-photo')).toMatchObject({ imageOnly: true });
  });

  it('a file is the joiner’s when it is an onboarding document with no uploader account', () => {
    expect(isJoinerFile({ purpose: 'ONBOARDING_DOCUMENT', uploadedById: null })).toBe(true);
    expect(isJoinerFile({ purpose: 'ONBOARDING_DOCUMENT', uploadedById: 'hr-id' })).toBe(false);
    expect(isJoinerFile({ purpose: 'PREOFFER_DOCUMENT', uploadedById: null })).toBe(false);
  });
});

describe('BR-ONB-022 the joiner’s papers at submit', () => {
  const fields = (slots: string[], t: 'UAE' | 'INDIA') => joinerDocumentProblems(new Set(slots), t).map((p) => p.field);

  it('needs the passport size photo, and both pages of the passport or neither', () => {
    expect(fields([], 'UAE')).toEqual(['documents.passport-photo']);
    expect(fields(['passport-photo'], 'UAE')).toEqual([]);
    expect(fields(['passport-photo', 'passport-front'], 'UAE')).toEqual(['documents.passport']);
    expect(fields(['passport-photo', 'passport-front', 'passport-back'], 'UAE')).toEqual([]);
  });

  it('India: both sides of the Aadhaar card or neither (the UAE list has no Aadhaar)', () => {
    expect(fields(['passport-photo', 'aadhaar-back'], 'INDIA')).toEqual(['documents.aadhaar']);
    expect(fields(['passport-photo', 'aadhaar-front', 'aadhaar-back'], 'INDIA')).toEqual([]);
    expect(fields(['passport-photo', 'aadhaar-back'], 'UAE')).toEqual([]);
    expect(joinerDocumentProblems(new Set(['passport-back', 'passport-photo']), 'INDIA')[0]?.message).toMatch(
      /front and the back page/,
    );
  });
});

describe('BR-ONB-003 the link', () => {
  const form = { status: 'OPENED' as const, lastDay: '2027-01-08' };
  it('opens while the case is being filled in and until its last day', () => {
    expect(linkOpen(form, 'DRAFT', '2027-01-08')).toBe(true);
    expect(linkOpen(form, 'SENT_BACK', '2027-01-01')).toBe(true);
    expect(linkOpen({ ...form, status: 'SUBMITTED' }, 'DRAFT', '2027-01-01')).toBe(true);
  });
  it('is dead once stopped, past its last day or when the case moved on', () => {
    expect(linkOpen(form, 'DRAFT', '2027-01-09')).toBe(false);
    expect(linkOpen({ ...form, status: 'REVOKED' }, 'DRAFT', '2027-01-01')).toBe(false);
    expect(linkOpen(form, 'PENDING_APPROVAL', '2027-01-01')).toBe(false);
    expect(linkOpen(form, 'DISCARDED', '2027-01-01')).toBe(false);
  });
  it('a submitted form never changes; it is imported, not sent again', () => {
    expect(() => assertJoinerCanEdit('SUBMITTED')).toThrow(/already submitted/);
    expect(() => assertJoinerCanEdit('OPENED')).not.toThrow();
    expect(() => assertNewLinkAllowed('SUBMITTED')).toThrow(/already submitted/);
    expect(() => assertNewLinkAllowed(null)).not.toThrow();
    expect(() => assertNewLinkAllowed('REVOKED')).not.toThrow();
    expect(() => assertImportable('OPENED')).toThrow(/not submitted/);
    expect(() => assertImportable('SUBMITTED')).not.toThrow();
    expect(() => assertRevocable('SENT')).not.toThrow();
    expect(() => assertRevocable('SUBMITTED')).toThrow(/no open/);
  });
});

describe('D7 the joiner’s required fields (BR-ONB-022)', () => {
  it('complete UAE and India answers have no problems', () => {
    expect(joinerProblems(uaeAnswers(), UAE)).toEqual([]);
    expect(joinerProblems(indiaAnswers(), INDIA)).toEqual([]);
  });

  it('empty answers list every required field, India with Aadhaar, PAN, IFSC and PF', () => {
    const fields = (ctx: JoinerContext) => joinerProblems({}, ctx).map((p) => p.field);
    expect(fields(UAE)).toEqual([
      'personal.dob',
      'personal.gender',
      'personal.nationality',
      'personal.personalMobile',
      'personal.personalEmail',
      'personal.currentAddress',
      'identity.passportNumber',
      'bank.bankName',
      'bank.accountName',
      'bank.accountNumber',
      'emergency.0.name',
      'emergency.0.relationship',
      'emergency.0.mobile',
      'declared',
    ]);
    expect(fields(INDIA)).toEqual(
      expect.arrayContaining([
        'personal.firstName',
        'personal.lastName',
        'identity.aadhaar',
        'identity.aadhaarName',
        'identity.pan',
        'identity.panName',
        'bank.branchCode',
        'bank.branchName',
        'bank.pfEnrolled',
      ]),
    );
  });

  it('checks formats: age 18, IBAN, Aadhaar, PAN, UAN with its mobile, passport and its expiry', () => {
    const a = uaeAnswers();
    a.personal!.dob = '2010-01-01';
    a.bank!.accountNumber = 'AE000000000000000000000';
    a.identity = { passportNumber: 'N12', emiratesId: '784-12' };
    expect(joinerProblems(a, UAE).map((p) => p.field)).toEqual([
      'personal.dob',
      'identity.emiratesId',
      'identity.passportNumber',
      'identity.passportExpiry',
      'bank.accountNumber',
    ]);
    const b = indiaAnswers();
    b.identity!.aadhaar = '1234';
    b.bank!.pfEnrolled = 'Yes';
    expect(joinerProblems(b, INDIA).map((p) => p.field)).toEqual(['identity.aadhaar', 'bank.uan', 'bank.uanMobile']);
  });

  it('emergency: the second contact only when started; never the joiner’s own number; UAE second is international', () => {
    const a = uaeAnswers();
    a.emergency = [
      { group: 'Local', name: 'Amina Test', relationship: 'Sister', mobile: '501234567' },
      { group: 'Home', name: 'Ravi Test', relationship: '', mobile: '+91 98765 43210' },
    ];
    expect(joinerProblems(a, UAE)).toEqual([
      { field: 'emergency.0.mobile', message: 'Give a number other than your own' },
      { field: 'emergency.1.relationship', message: 'Enter how they are related to you' },
    ]);
    a.emergency = [a.emergency[0]!, { group: 'Home', name: '', relationship: '', mobile: '' }];
    expect(joinerProblems(a, UAE).map((p) => p.field)).toEqual(['emergency.0.mobile']);
  });

  it('started rows must be complete; the declaration is needed', () => {
    const a = uaeAnswers();
    a.education = [
      { qualification: 'BSc', institution: '', course: '', field: '', startYear: '2018', endYear: '2016' },
    ];
    a.experience = [{ company: 'Acme', title: '', location: '', from: '2030-01-01', to: '', mode: 'Onsite' }];
    a.family = [{ name: 'Kid 2', relationship: 'Son', occupation: '', dob: '' }];
    a.declared = false;
    expect(joinerProblems(a, UAE).map((p) => p.field)).toEqual([
      'education.0.institution',
      'education.0.endYear',
      'experience.0.title',
      'experience.0.from',
      'family.0.name',
      'declared',
    ]);
  });

  it('mobiles are kept as local digits; a UAE second contact keeps its international number', () => {
    expect(localDigits('+971 50 123 4567', UAE)).toBe('501234567');
    expect(localDigits('0501234567', UAE)).toBe('501234567');
    expect(localDigits('12345', UAE)).toBe('');
    const a = uaeAnswers();
    a.emergency!.push({ group: 'Home', name: 'Ravi Test', relationship: 'Father', mobile: ' +91 98765 43210 ' });
    const out = withLocalPhones(a, UAE);
    expect(out.personal.personalMobile).toBe('501234567');
    expect(out.emergency.map((r) => r.mobile)).toEqual(['559876543', '+91 98765 43210']);
  });
});

describe('BR-ONB-023 import into the case', () => {
  it('the joiner’s values replace the case’s; what they left empty keeps the case’s; rows replace rows', () => {
    const draft = {
      personal: { fullName: 'Zara Test', personalEmail: 'old@example.com', bloodGroup: 'O+' },
      employment: { companyId: 'c1', workEmail: 'zara@gs-it.ae' },
      identity: { passportNumber: 'v1.sealed-old' },
      experience: { totalExperience: '5 years', rows: [] },
      education: [{ qualification: 'Old', institution: 'Old', course: '', field: '', startYear: '', endYear: '' }],
    };
    const a: JoiningAnswers = {
      personal: { personalEmail: 'zara@example.com', bloodGroup: '', dob: '1995-04-12' },
      identity: { passportNumber: 'v1.sealed-new', passportExpiry: '2030-01-01' },
      emergency: [{ group: 'Local', name: 'Amina', relationship: 'Sister', mobile: '559876543' }],
      education: [],
      experience: [{ company: 'Acme', title: 'Engineer', location: '', from: '2020-01-01', to: '', mode: 'Onsite' }],
      family: [{ name: '', relationship: '', occupation: '', dob: '' }],
    };
    const out = importIntoDraft(draft, a);
    expect(out.personal).toEqual({
      fullName: 'Zara Test',
      personalEmail: 'zara@example.com',
      bloodGroup: 'O+',
      dob: '1995-04-12',
    });
    expect(out.employment).toEqual(draft.employment);
    expect(out.identity).toEqual({ passportNumber: 'v1.sealed-new', passportExpiry: '2030-01-01' });
    expect(out.emergency).toHaveLength(1);
    expect(out.education).toEqual(draft.education);
    expect(out.experience).toEqual({ totalExperience: '5 years', rows: a.experience });
    expect(out.family).toBeUndefined();
    expect(importedSections(a)).toEqual(['personal', 'identity', 'emergency', 'experience']);
  });
});
