import { checkNewEmployee, type NewEmployee, type NewEmployeeContext } from './new-employee.rules.js';

const profile = {
  firstName: null,
  middleName: null,
  lastName: null,
  dateOfBirth: '1995-04-12',
  nationality: 'India',
  gender: 'Male',
  maritalStatus: 'Single',
  bloodGroup: null,
  personalEmail: 'zayd@example.com',
  personalMobile: '+971 501234567',
  currentAddress: 'Dubai',
  permanentAddress: null,
  workPhone: null,
  extension: null,
  seatingLocation: null,
  probationEnd: '2027-07-10',
  totalExperience: null,
};

const valid: NewEmployee = {
  fullName: 'Zayd Rahman',
  email: 'zayd@gs-it.ae',
  locationId: 'Dubai',
  companyId: 'co',
  departmentId: 'dep',
  designationId: 'des',
  reportingManagerId: null,
  employmentType: 'PERMANENT',
  dateOfJoining: '2027-01-10',
  profile,
  emergencyContacts: [
    { group: 'Local Emergency Contact (UAE)', name: 'Amina', relationship: 'Sister', mobile: '+971 501112233' },
  ],
  experience: [],
  education: [{ qualification: 'BSc', institution: '', course: '', field: '', startYear: 2012, endYear: 2016 }],
  family: [],
  identityBank: {
    passportNumber: 'n1234567',
    passportExpiry: '2031-01-01',
    accountNumber: 'AE070331234567890123456',
    bankName: 'ENBD',
  },
  salary: { earnings: [{ label: 'Basic Salary', amount: '9000' }], deductions: [] },
};

const ctx: NewEmployeeContext = {
  template: 'UAE',
  today: '2026-12-04',
  seating: ['Floor 2'],
  emailTaken: false,
  facts: {
    location: { id: 'Dubai' },
    company: { id: 'co', status: 'ACTIVE', locationId: null },
    department: { id: 'dep', companyId: 'co', locationIds: ['Dubai'] },
    designation: { id: 'des', departmentId: 'dep' },
    manager: null,
  },
};

describe('BR-ONB-010 a new employee from Onboarding gets every rule the employee pages apply', () => {
  it('accepts a valid record', () => {
    expect(checkNewEmployee(valid, ctx)).toEqual([]);
  });

  it('refuses list values, phones and emails the profile page would refuse', () => {
    const fields = checkNewEmployee(
      {
        ...valid,
        email: 'not-an-email',
        profile: { ...profile, gender: 'Robot', personalMobile: '12', seatingLocation: 'Roof' },
        emergencyContacts: [{ group: 'Primary Emergency Contact', name: '', relationship: 'x', mobile: '1' }],
      },
      ctx,
    ).map((p) => p.field);
    expect(fields).toEqual(
      expect.arrayContaining([
        'email',
        'profile.gender',
        'profile.personalMobile',
        'profile.seatingLocation',
        'emergencyContacts.0.name',
        'emergencyContacts.0.mobile',
        'emergencyContacts.0.group',
      ]),
    );
  });

  it('a work email someone has is refused', () => {
    expect(checkNewEmployee(valid, { ...ctx, emailTaken: true })).toEqual([
      { field: 'email', message: expect.stringMatching(/already/) },
    ]);
  });

  it('identity and bank formats (BR-EMP-001/008/009): another country’s fields and a bad IBAN', () => {
    const fields = checkNewEmployee(
      {
        ...valid,
        identityBank: { ...valid.identityBank, pan: 'ABCDE1234F', accountNumber: 'AE000000000000000000000' },
      },
      ctx,
    ).map((p) => p.field);
    expect(fields).toEqual(['identityBank.pan', 'identityBank.accountNumber']);
  });

  it('salary: money amounts, deductions not above earnings', () => {
    expect(
      checkNewEmployee(
        { ...valid, salary: { earnings: [{ label: 'Basic Salary', amount: 'lots' }], deductions: [] } },
        ctx,
      ),
    ).toEqual([{ field: 'salary', message: expect.any(String) }]);
    expect(
      checkNewEmployee(
        {
          ...valid,
          salary: {
            earnings: [{ label: 'Basic Salary', amount: '100' }],
            deductions: [{ label: 'Advance', amount: '200' }],
          },
        },
        ctx,
      ).map((p) => p.field),
    ).toEqual(['salary.deductions']);
  });

  it('placement (BR-EMP-002): an inactive organization or a department elsewhere', () => {
    const fields = checkNewEmployee(valid, {
      ...ctx,
      facts: {
        ...ctx.facts,
        company: { id: 'co', status: 'INACTIVE', locationId: null },
        department: { id: 'dep', companyId: 'co', locationIds: ['Kochi'] },
      },
    }).map((p) => p.field);
    expect(fields).toEqual(['companyId', 'departmentId']);
  });
});
