import { randomInt } from 'node:crypto';
import type { hiringWorld } from '../hiring/hiring-fixtures.js';

type World = Awaited<ReturnType<typeof hiringWorld>>;

export const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** A UAE IBAN with a valid ISO 13616 checksum (AE + 2 check digits + 19 digits), different every call. */
export function uaeIban(): string {
  const bban = Array.from({ length: 19 }, () => randomInt(0, 10)).join('');
  const check = 98n - (BigInt(`${bban}101400`) % 97n); // "AE00" → A=10, E=14, then 00
  return `AE${String(check).padStart(2, '0')}${bban}`;
}

/** An offer accepted by a new candidate (Dubai, AED); returns its id and code. */
export async function acceptedOffer(w: World) {
  const job = await w.job(true);
  const created = await w.send('hr', 'post', '/candidates', w.candidate({ jobId: job.id })).expect(201);
  const appId = created.body.applications[0].id as string;
  await w.send('hr', 'post', `/applications/${appId}/move`, { stage: 'OFFER' }).expect(200);
  await w.send('hr', 'post', `/applications/${appId}/documents/waive`, { reason: 'Internal move' }).expect(200);
  const offer = (
    await w
      .send('hr', 'post', `/applications/${appId}/offer`, {
        lines: [
          { label: 'Basic', amount: '9000' },
          { label: 'Housing', amount: '3000' },
        ],
        joiningDate: future(20),
        probationMonths: 6,
        expiryDate: future(10),
      })
      .expect(201)
  ).body;
  await w.send('hr', 'post', `/offers/${offer.id}/letter`).expect(200);
  await w.send('hr', 'post', `/offers/${offer.id}/send`).expect(200);
  await w.send('hr', 'post', `/offers/${offer.id}/response`, { decision: 'ACCEPTED' }).expect(200);
  return { offerId: offer.id as string, code: offer.code as string };
}

/** A GS IT department in Dubai of its own, so the employees these tests create never change the head counts other
    suites assert on the seeded departments (e.g. BR-ORG-016). */
async function joinersDepartment(w: World, companyId: string) {
  return w.prisma.department.upsert({
    where: { companyId_name: { companyId, name: 'Onboarding E2E' } },
    update: {},
    create: {
      companyId,
      name: 'Onboarding E2E',
      locations: { create: [{ locationId: 'Dubai' }] },
      designations: { create: [{ title: 'Joiner' }] },
    },
    include: { designations: { orderBy: { title: 'asc' } } },
  });
}

/** Every step of a UAE (Dubai) wizard, filled in correctly, for a GS IT department of the tests' own. */
export async function completeUaeDraft(w: World, tag: string) {
  const gsit = await w.prisma.company.findUniqueOrThrow({ where: { shortCode: 'GSIT' } });
  const dept = await joinersDepartment(w, gsit.id);
  return {
    personal: {
      fullName: 'Zayd Rahman',
      personalMobile: '501234567',
      personalEmail: `zayd.${tag}@example.com`,
      dob: '1995-04-12',
      nationality: 'India',
      gender: 'Male',
      maritalStatus: 'Single',
      bloodGroup: 'O+',
      currentAddress: 'Al Barsha, Dubai',
      permanentAddress: 'Kochi, Kerala',
    },
    employment: {
      companyId: gsit.id,
      departmentId: dept.id,
      designationId: dept.designations[0]!.id,
      managerId: w.id.teamLead,
      employmentType: 'Permanent',
      workEmail: `zayd.${tag}@gs-it.ae`,
      joiningDate: future(20),
      extension: '201',
    },
    identity: {
      passportNumber: `N${randomInt(1_000_000, 9_999_999)}`,
      passportExpiry: '2031-05-01',
      emiratesId: `784-1995-${randomInt(1_000_000, 9_999_999)}-1`,
      emiratesIdExpiry: '2028-01-01',
    },
    emergency: [
      {
        group: 'Local Emergency Contact (UAE)',
        name: 'Amina Rahman',
        relationship: 'Sister',
        mobile: '+971 50 111 2233',
      },
    ],
    experience: {
      totalExperience: '4.5 years',
      rows: [
        {
          company: 'Emirates Networks LLC',
          title: 'Network Engineer',
          location: 'Dubai',
          from: '2021-03-01',
          to: '2026-11-30',
          mode: 'Onsite',
        },
      ],
    },
    education: [
      {
        qualification: "Bachelor's Degree",
        institution: 'Example University',
        course: 'BTech',
        field: 'Computer Science',
        startYear: '2012',
        endYear: '2016',
      },
    ],
    family: [],
    bank: {
      paymentMode: 'WPS Transfer',
      bankName: 'Emirates NBD',
      accountName: 'Zayd Rahman',
      accountNumber: uaeIban(),
    },
    salary: {
      earnings: [
        { label: 'Basic Salary', amount: '9000' },
        { label: 'Accommodation Allowance', amount: '3000' },
      ],
      deductions: [],
      pfFullWage: false,
    },
  };
}

/** Everything a UAE joiner must give on the joining form, correctly (mobiles typed the way people do). */
export const joinerAnswers = (tag: string) => ({
  personal: {
    personalMobile: '+971 50 123 4567',
    personalEmail: `zayd.${tag}@example.com`,
    dob: '1995-04-12',
    nationality: 'India',
    gender: 'Male',
    maritalStatus: 'Single',
    currentAddress: 'Al Barsha, Dubai',
    permanentAddress: 'Kochi, Kerala',
  },
  identity: { passportName: 'Zayd Rahman', passportNumber: 'N1234567', passportExpiry: future(800) },
  bank: { bankName: 'Emirates NBD', accountName: 'Zayd Rahman', accountNumber: uaeIban() },
  emergency: [
    { group: 'Local Emergency Contact (UAE)', name: 'Amina Rahman', relationship: 'Sister', mobile: '055 987 6543' },
  ],
  education: [
    {
      qualification: 'B.Tech',
      institution: 'CUSAT',
      course: 'Computer Science',
      field: 'Engineering',
      startYear: '2013',
      endYear: '2017',
    },
  ],
  declared: true,
});
