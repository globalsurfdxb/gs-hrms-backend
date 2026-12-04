import { mailDate, mailValues, type MailContextData } from './mail-values.js';

const base: MailContextData = {
  candidate: { name: '  Priya   Nair ' },
  job: {
    title: 'Network Engineer',
    department: 'Cloud & Infra',
    city: 'Dubai',
    country: 'United Arab Emirates',
    company: 'Global Surf IT',
    recruiter: 'Aslima',
  },
  interview: null,
  offer: null,
};

describe('BR-HIR-039 email values', () => {
  it('fills the candidate, job, company and the job’s recruiter (not the person clicking)', () => {
    expect(mailValues(base)).toMatchObject({
      'candidate.firstName': 'Priya',
      'candidate.fullName': 'Priya   Nair',
      'job.title': 'Network Engineer',
      'job.department': 'Cloud & Infra',
      'job.location': 'Dubai, United Arab Emirates',
      'company.name': 'Global Surf IT',
      'recruiter.name': 'Aslima',
    });
    expect(mailValues({ ...base, job: { ...base.job, recruiter: null } })['recruiter.name']).toBeUndefined();
  });

  it('shows the interview in its own time zone, and the office for an in-person interview without a link', () => {
    const v = mailValues({
      ...base,
      interview: {
        round: 'TECHNICAL',
        startsAt: new Date('2026-12-10T06:00:00Z'),
        timezone: 'Asia/Dubai',
        mode: 'IN_PERSON',
        link: ' ',
      },
    });
    expect(v).toMatchObject({
      'interview.round': 'Technical interview',
      'interview.date': '10 Dec 2026',
      'interview.time': '10:00',
      'interview.mode': 'In person',
      'interview.link': 'Our office (we will share the directions)',
    });
  });

  it('uses the offer’s dates and company, and only the private links the event passed in', () => {
    const v = mailValues({
      ...base,
      offer: { joiningDate: new Date('2027-01-11'), expiryDate: new Date('2026-12-19'), company: 'GS Cloud LLC' },
      links: { offer: 'https://hrms.example.com/offer/respond/abc' },
    });
    expect(v['offer.joiningDate']).toBe('11 Jan 2027');
    expect(v['offer.expiryDate']).toBe('19 Dec 2026');
    expect(v['company.name']).toBe('GS Cloud LLC');
    expect(v['offer.link']).toBe('https://hrms.example.com/offer/respond/abc');
    expect(v['docs.link']).toBeUndefined();
  });

  it('formats dates as the frontend', () => {
    expect(mailDate('2026-03-05')).toBe('5 Mar 2026');
  });
});
