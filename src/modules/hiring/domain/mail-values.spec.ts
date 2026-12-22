import { followRecruiter, mailDate, mailValues, type MailContextData } from './mail-values.js';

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

describe('step 5a-ii PR 3: documents values', () => {
  const docs: MailContextData['docs'] = {
    dueDate: new Date('2026-11-05T00:00:00Z'),
    linkLastDay: '2026-11-14',
    items: [
      { label: 'Passport', hint: 'Front and back pages', required: true, status: 'REJECTED', note: 'Blurred' },
      { label: 'Experience letters', hint: '', required: false, status: 'VERIFIED', note: null },
      { label: 'PAN card', hint: '', required: true, status: 'REJECTED', note: null },
    ],
    referral: { status: 'REJECTED', note: null },
  };

  it('fills the due date, the checklist (frontend slotList) and what was sent back (issuesText)', () => {
    const v = mailValues({ ...base, docs });
    expect(v['docs.dueDate']).toBe('5 Nov 2026');
    expect(v['docs.linkLastDay']).toBe('14 Nov 2026'); // L1
    expect(v['docs.list']).toBe('- Passport (front and back pages)\n- Experience letters [optional]\n- PAN card');
    expect(v['docs.issues']).toBe(
      '- Passport: Blurred\n- PAN card: please send a clearer or correct copy\n' +
        '- Background verification referral: please check the contact details',
    );
  });

  it('leaves docs.issues empty (unfilled) when nothing was sent back, and every docs field without a request', () => {
    const clean = { ...docs!, items: [docs!.items[1]!], referral: { status: 'VERIFIED', note: null } };
    expect(mailValues({ ...base, docs: clean })['docs.issues']).toBeUndefined();
    const v = mailValues({ ...base, docs: null });
    expect(v['docs.list']).toBeUndefined();
    expect(v['docs.dueDate']).toBeUndefined();
  });
});

describe('BR-HIR-064 candidate feedback values', () => {
  const base: MailContextData = {
    candidate: { name: 'Priya Nair' },
    job: {
      title: 'Network Engineer',
      department: 'IT',
      city: 'Dubai',
      country: 'UAE',
      company: 'GS IT',
      recruiter: null,
    },
    interview: null,
    offer: null,
  };

  it('fills the notice when the job asks, the link’s last day and the link the event passed in', () => {
    const v = mailValues({
      ...base,
      feedback: { asks: true, linkLastDay: '2026-12-25' },
      links: { feedback: 'https://hrms.example.com/feedback/abc' },
    });
    expect(v['feedback.notice']).toMatch(/short form/);
    expect(v['feedback.linkLastDay']).toBe('25 Dec 2026');
    expect(v['feedback.link']).toBe('https://hrms.example.com/feedback/abc');
  });

  it('leaves them empty otherwise', () => {
    const v = mailValues({ ...base, feedback: { asks: false, linkLastDay: null } });
    expect(v['feedback.notice']).toBeUndefined();
    expect(v['feedback.linkLastDay']).toBeUndefined();
    expect(v['feedback.link']).toBeUndefined();
  });
});

describe('BR-ONB-024 joining form email values', () => {
  it('fills the complete-by day, the list and the link onboarding passed in', () => {
    const v = mailValues({
      ...base,
      onboarding: { dueDate: '2027-01-05', documents: '- Passport\n- Bank details' },
      links: { onboarding: 'https://hrms.example.com/onboarding/form/abc' },
    });
    expect(v).toMatchObject({
      'onboarding.dueDate': '5 Jan 2027',
      'onboarding.documents': '- Passport\n- Bank details',
      'onboarding.link': 'https://hrms.example.com/onboarding/form/abc',
    });
  });

  it('leaves them empty without the joining form, and an empty list unfilled', () => {
    const none = mailValues(base);
    expect(none['onboarding.dueDate']).toBeUndefined();
    expect(none['onboarding.link']).toBeUndefined();
    expect(
      mailValues({ ...base, onboarding: { dueDate: '2027-01-05', documents: ' ' } })['onboarding.documents'],
    ).toBeUndefined();
  });
});

describe('BR-HIR-074 a waiting email follows a recruiter change', () => {
  const mail = (body: string, subject = 'You are shortlisted', missing: string[] = []) => ({ subject, body, missing });
  const signed = (name: string) =>
    `Hi Priya,\n\nThanks for applying.\n\nKind regards,\n${name}\nGS IT · Talent Acquisition`;

  it('puts the new recruiter in place of the old one', () => {
    expect(followRecruiter(mail(signed('Dev TA Manager')), 'Dev TA Manager', 'Dev Recruiter')).toEqual(
      mail(signed('Dev Recruiter')),
    );
  });

  it('fills a {{recruiter.name}} left empty, with or without spaces, and drops it from the missing fields', () => {
    const before = mail(signed('{{recruiter.name}}'), 'From {{ recruiter.name }}', [
      'recruiter.name',
      'offer.expiryDate',
    ]);
    expect(followRecruiter(before, null, 'Dev Recruiter')).toEqual(
      mail(signed('Dev Recruiter'), 'From Dev Recruiter', ['offer.expiryDate']),
    );
  });

  it('matches whole names only, every time they appear, in the subject too', () => {
    const before = mail('Asha Nairobi met Asha Nair.\nAsha Nair', 'Asha Nair will call');
    expect(followRecruiter(before, 'Asha Nair', 'Ravi Kumar')).toEqual(
      mail('Asha Nairobi met Ravi Kumar.\nRavi Kumar', 'Ravi Kumar will call'),
    );
  });

  it('replaces once when the new name contains the old one', () => {
    expect(followRecruiter(mail(signed('Asha')), 'Asha', 'Asha Nair')?.body).toBe(signed('Asha Nair'));
  });

  it('treats the old name as plain text, and a $ in the new name as plain text', () => {
    expect(followRecruiter(mail('Signed: A.B (TA)'), 'A.B (TA)', 'C $& D')?.body).toBe('Signed: C $& D');
    expect(followRecruiter(mail('Signed: AxB (TA)'), 'A.B (TA)', 'C D')).toBeNull();
  });

  it('changes nothing when neither name nor field is there, or the name is the same', () => {
    expect(followRecruiter(mail(signed('Someone Else')), 'Dev TA Manager', 'Dev Recruiter')).toBeNull();
    expect(followRecruiter(mail(signed('Dev Recruiter')), 'Dev Recruiter', 'Dev Recruiter')).toBeNull();
  });

  it('keeps the subject within its 300 characters', () => {
    const long = `${'x'.repeat(290)} Dev`;
    expect(followRecruiter(mail('', long), 'Dev', 'A much longer name')?.subject).toHaveLength(300);
  });
});
