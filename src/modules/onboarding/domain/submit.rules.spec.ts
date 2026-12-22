import type { Draft } from './onboarding-draft.js';
import {
  ageOn,
  assertDecidable,
  assertMayGrantRole,
  assertNotEditor,
  assertNotOwnSubmission,
  assertResubmittable,
  assertSubmittable,
  draftFieldOf,
  editorsOf,
  keptAfterApproval,
  placed,
  probationEnd,
  requiredProblems,
} from './submit.rules.js';

const UAE = { template: 'UAE' as const, phoneDigits: 9, today: '2026-12-04' };
const INDIA = { template: 'INDIA' as const, phoneDigits: 10, today: '2026-12-04' };

const complete: Draft = {
  personal: {
    fullName: 'Zayd Rahman',
    personalMobile: '501234567',
    personalEmail: 'zayd@example.com',
    dob: '1995-04-12',
    nationality: 'India',
    gender: 'Male',
    maritalStatus: 'Single',
    currentAddress: 'Al Barsha, Dubai',
  },
  employment: {
    companyId: 'c',
    departmentId: 'd',
    designationId: 'g',
    employmentType: 'Permanent',
    workEmail: 'zayd@gs-it.ae',
    joiningDate: '2027-01-10',
  },
  identity: { passportNumber: 'sealed', passportExpiry: '2031-01-01' },
  emergency: [{ group: 'Local Emergency Contact (UAE)', name: 'Amina', relationship: 'Sister', mobile: '501112233' }],
  bank: { paymentMode: 'WPS Transfer', bankName: 'ENBD', accountName: 'Zayd Rahman', accountNumber: 'sealed' },
  salary: { earnings: [{ label: 'Basic Salary', amount: '9000' }], deductions: [], pfFullWage: false },
};

describe('BR-ONB-012 probation end', () => {
  it('is joining + 6 months, clamped to the month’s last day', () => {
    expect(probationEnd('2027-01-10')).toBe('2027-07-10');
    expect(probationEnd('2026-08-31')).toBe('2027-02-28');
    expect(probationEnd('2027-08-31')).toBe('2028-02-29');
  });
});

describe('D7 required before submit', () => {
  it('a complete UAE draft has no problems', () => {
    expect(requiredProblems(complete, UAE)).toEqual([]);
  });

  it('an empty draft lists every required field, on its step', () => {
    const p = requiredProblems({}, INDIA);
    const fields = p.map((x) => x.field);
    expect(fields).toEqual(
      expect.arrayContaining([
        'personal.firstName',
        'personal.lastName',
        'personal.dob',
        'employment.workEmail',
        'identity.aadhaar',
        'identity.pan',
        'emergency',
        'bank.branchCode',
        'bank.pfEnrolled',
        'salary.earnings',
      ]),
    );
    expect(p.find((x) => x.field === 'identity.pan')?.step).toBe(3);
    expect(p.find((x) => x.field === 'bank.pfEnrolled')?.step).toBe(7);
  });

  it('the joiner is at least 18 (D7); names have no digits; the mobile has the location’s digits', () => {
    expect(ageOn('2008-12-05', '2026-12-04')).toBe(17);
    expect(ageOn('2008-12-04', '2026-12-04')).toBe(18);
    const young = requiredProblems({ ...complete, personal: { ...complete.personal, dob: '2009-01-01' } }, UAE);
    expect(young).toEqual([expect.objectContaining({ field: 'personal.dob', message: expect.stringMatching(/18/) })]);
    const odd = requiredProblems(
      { ...complete, personal: { ...complete.personal, fullName: 'Zayd 2', personalMobile: '50123' } },
      UAE,
    );
    expect(odd.map((x) => x.field)).toEqual(['personal.fullName', 'personal.personalMobile']);
  });

  it('BR-ONB-008: India, enrolled in PF, needs the UAN and its linked mobile', () => {
    const fields = requiredProblems({ bank: { pfEnrolled: 'Yes' } }, INDIA).map((x) => x.field);
    expect(fields).toEqual(expect.arrayContaining(['bank.uan', 'bank.uanMobile']));
    const no = requiredProblems({ bank: { pfEnrolled: 'No' } }, INDIA).map((x) => x.field);
    expect(no).not.toContain('bank.uan');
  });

  it('a passport needs its expiry; Basic must be more than zero', () => {
    const p = requiredProblems(
      {
        ...complete,
        identity: { passportNumber: 'sealed' },
        salary: { earnings: [{ label: 'Basic Salary', amount: '0' }], deductions: [], pfFullWage: false },
      },
      UAE,
    );
    expect(p.map((x) => x.field)).toEqual(['identity.passportExpiry', 'salary.earnings']);
  });
});

describe('problems from the employees module are placed on the wizard step that fixes them', () => {
  it('maps employee record fields to draft fields', () => {
    expect(draftFieldOf('email')).toBe('employment.workEmail');
    expect(draftFieldOf('profile.dateOfBirth')).toBe('personal.dob');
    expect(draftFieldOf('profile.seatingLocation')).toBe('employment.seating');
    expect(draftFieldOf('identityBank.accountNumber')).toBe('bank.accountNumber');
    expect(draftFieldOf('identityBank.emiratesId')).toBe('identity.emiratesId');
    expect(draftFieldOf('experience.1.toDate')).toBe('experience.rows.1.to');
    expect(draftFieldOf('emergencyContacts.0.mobile')).toBe('emergency.0.mobile');
    expect(draftFieldOf('reportingManagerId')).toBe('employment.managerId');
    expect(placed({ field: 'identityBank.pan', message: 'x' })).toEqual({
      step: 3,
      field: 'identity.pan',
      message: 'x',
    });
    expect(placed({ field: 'salary.deductions', message: 'x' }).step).toBe(8);
  });
});

describe('case rules (spec §4)', () => {
  it('submit from DRAFT, resubmit from SENT_BACK, decide PENDING_APPROVAL (BR-ONB-005/006)', () => {
    expect(() => assertSubmittable('DRAFT')).not.toThrow();
    expect(() => assertSubmittable('SENT_BACK')).toThrow(/not yet submitted/);
    expect(() => assertResubmittable('SENT_BACK')).not.toThrow();
    expect(() => assertResubmittable('DRAFT')).toThrow(/sent-back/);
    expect(() => assertDecidable('PENDING_APPROVAL')).not.toThrow();
    expect(() => assertDecidable('APPROVED')).toThrow(/awaiting approval/);
  });

  it('BR-ONB-014: the submitter does not decide', () => {
    expect(() => assertNotOwnSubmission('a', 'a')).toThrow(/other than/);
    expect(() => assertNotOwnSubmission('a', 'b')).not.toThrow();
  });

  it('BR-ONB-014: nobody who saved the case, changed its documents or filled it from the joining form approves it', () => {
    const editors = editorsOf([
      { action: 'started', actorId: 's' },
      { action: 'saved', actorId: 'x' },
      { action: 'submitted', actorId: 'y' },
      { action: 'saved', actorId: null },
      { action: 'document_added', actorId: 'd' },
      { action: 'document_removed', actorId: 'r' },
      { action: 'joining_form_sent', actorId: 'l' },
      { action: 'joining_form_saved', actorId: null },
      { action: 'joining_form_imported', actorId: 'i' },
    ]);
    expect([...editors]).toEqual(['x', 'd', 'r', 'i']);
    expect(() => assertNotEditor(editors, 'x')).toThrow(/did not fill in/);
    expect(() => assertNotEditor(editors, 's')).not.toThrow();
  });

  it('BR-ONB-013: Super Admin or HR as the role needs a Super Admin approver', () => {
    const hr = { name: 'HR', system: true };
    expect(() => assertMayGrantRole(hr, { roleName: 'HR' })).toThrow(/Super Admin/);
    expect(() => assertMayGrantRole(hr, { roleName: 'Super Admin' })).not.toThrow();
    expect(() => assertMayGrantRole({ name: 'Team Lead', system: true }, { roleName: 'HR' })).not.toThrow();
    // A custom role named like a system one is not privileged by name (BR-IAM-006 covers its grants).
    expect(() => assertMayGrantRole({ name: 'HR', system: false }, { roleName: 'HR' })).not.toThrow();
  });

  it('after approval the case keeps only its settings (D13)', () => {
    const kept = keptAfterApproval({
      ...complete,
      salary: { earnings: [{ label: 'Basic Salary', amount: '9000' }], deductions: [], pfFullWage: true },
      documents: {
        expiries: {},
        details: { Passport: 'sealed' },
        notifyEmployee: true,
        reminderDays: [30],
        reminderTo: ['HR'],
      },
      assets: { flags: ['Laptop'] },
    });
    expect(JSON.parse(JSON.stringify(kept))).toEqual({
      salary: { earnings: [], deductions: [], pfFullWage: true },
      documents: { expiries: {}, details: {}, notifyEmployee: true, reminderDays: [30], reminderTo: ['HR'] },
      assets: { flags: ['Laptop'] },
    });
  });
});
