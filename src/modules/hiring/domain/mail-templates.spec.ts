import {
  BUILT_IN_TEMPLATES,
  MAIL_FIELDS,
  mailHtml,
  mailText,
  modeAllowed,
  renderMail,
  retentionCutoff,
  RULE_INFO,
  ruleWarnings,
  sampleValues,
  stageMailKey,
  unfilledFields,
  unknownFields,
} from './mail-templates.js';

describe('BR-HIR-035 built-in email templates', () => {
  it('has the frontend’s 15 templates and the two feedback emails, each using only known fields', () => {
    expect(Object.keys(BUILT_IN_TEMPLATES)).toHaveLength(17);
    for (const t of Object.values(BUILT_IN_TEMPLATES)) {
      expect(unknownFields(`${t.subject}\n${t.body}`)).toEqual([]);
    }
  });

  it('every merge field has a sample, and only links are private', () => {
    expect(MAIL_FIELDS).toHaveLength(27);
    expect(MAIL_FIELDS.filter((f) => f.marker).map((f) => f.key)).toEqual([
      'onboarding.link',
      'offer.link',
      'docs.link',
      'feedback.link',
    ]);
  });
});

describe('BR-HIR-036 unknown fields', () => {
  it('lists fields the system cannot fill, once each', () => {
    expect(unknownFields('Hi {{candidate.firstName}} {{ salary }} {{salary}} {{job.title}}')).toEqual(['salary']);
  });
});

describe('BR-HIR-038 rule warnings', () => {
  const t = (body: string) => ({ subject: 's', body });
  it('warns about interview fields outside interview events and offer fields outside offer sent / hired', () => {
    expect(ruleWarnings('SCREENING', t('{{interview.date}}'))).toHaveLength(1);
    expect(ruleWarnings('INTERVIEW_SCHEDULED', t('{{interview.date}}'))).toEqual([]);
    expect(ruleWarnings('REJECTED', t('{{offer.link}}'))).toHaveLength(1);
    expect(ruleWarnings('OFFER_SENT', t('{{offer.link}}'))).toEqual([]);
    expect(ruleWarnings('REJECTED', t('{{docs.link}}'))).toHaveLength(1);
    expect(ruleWarnings('DOCS_NEEDS_CHANGES', t('{{docs.issues}} {{docs.link}}'))).toEqual([]);
    expect(ruleWarnings('APPLIED', null)).toEqual([]);
  });

  it('warns about joining form fields in every rule (only the joining form email from onboarding has them)', () => {
    expect(ruleWarnings('HIRED', t('{{onboarding.link}}'))).toHaveLength(1);
    expect(ruleWarnings('OFFER_SENT', t('{{onboarding.dueDate}} {{onboarding.documents}}'))).toHaveLength(1);
    expect(ruleWarnings('OFFER_SENT', t('{{offer.joiningDate}}'))).toEqual([]);
  });
});

describe('BR-HIR-039 rendering', () => {
  it('fills fields, keeps unfilled ones as {{field}} and lists them', () => {
    const r = renderMail(
      { subject: 'Offer: {{job.title}}', body: 'Hi {{candidate.firstName}}, {{interview.date}}' },
      { 'job.title': 'Network Engineer', 'candidate.firstName': 'Priya', 'interview.date': '  ' },
    );
    expect(r.subject).toBe('Offer: Network Engineer');
    expect(r.body).toBe('Hi Priya, {{interview.date}}');
    expect(r.missing).toEqual(['interview.date']);
    expect(unfilledFields(r.body)).toEqual(['interview.date']);
  });

  it('never fills a value twice, so {{…}} typed into a form stays text', () => {
    const r = renderMail(
      { subject: 's', body: 'Hi {{candidate.fullName}}' },
      {
        'candidate.fullName': '{{offer.link}}',
        'offer.link': 'https://hrms.example.com/offer/respond/secret',
      },
    );
    expect(r.body).toBe('Hi {{offer.link}}');
    expect(r.links).toEqual({});
  });

  it('keeps the subject on one line (no header injection)', () => {
    const r = renderMail(
      { subject: 'For {{candidate.fullName}}', body: 'b' },
      {
        'candidate.fullName': 'Priya\r\nBcc: attacker@example.com',
      },
    );
    expect(r.subject).toBe('For Priya Bcc: attacker@example.com');
  });

  it('masks private links in the text and returns the address separately (M2)', () => {
    const r = renderMail(
      { subject: 's', body: 'Open {{offer.link}}' },
      {
        'offer.link': 'https://hrms.example.com/offer/respond/abc',
      },
    );
    expect(r.body).toBe('Open [offer link]');
    expect(r.links).toEqual({ '[offer link]': 'https://hrms.example.com/offer/respond/abc' });
    expect(mailText(r.body, r.links)).toBe('Open https://hrms.example.com/offer/respond/abc');
  });

  it('adds the signature under the body', () => {
    expect(renderMail({ subject: 's', body: 'Body' }, {}, '  GS Talent team \n').body).toBe('Body\n\nGS Talent team');
  });

  it('fills every built-in with the sample values', () => {
    for (const t of Object.values(BUILT_IN_TEMPLATES)) expect(renderMail(t, sampleValues()).missing).toEqual([]);
  });
});

describe('BR-HIR-041 the email HTML', () => {
  it('escapes everything, makes paragraphs and line breaks, and links web addresses', () => {
    const html = mailHtml('Hi <b>Priya</b> & co,\n\nDate: 1 Dec\nLink: https://teams.example.com/x?a=1&b=2.', {});
    expect(html).toContain('<p style="margin:0 0 12px">Hi &lt;b&gt;Priya&lt;/b&gt; &amp; co,</p>');
    expect(html).toContain(
      'Date: 1 Dec<br>Link: <a href="https://teams.example.com/x?a=1&amp;b=2">https://teams.example.com/x?a=1&amp;b=2</a>.',
    );
    expect(html).not.toMatch(/<b>|<script/i);
  });

  it('turns a private-link marker into its link only when the address is given', () => {
    const url = 'https://hrms.example.com/offer/respond/abc';
    expect(mailHtml('Open [offer link] now', { '[offer link]': url })).toContain(
      `Open <a href="${url}">${url}</a> now`,
    );
    expect(mailHtml('Open [offer link] now', {})).toContain('Open [offer link] now');
  });

  it('cannot be tricked into an attribute by a quote in an address', () => {
    expect(mailHtml('x https://a.example.com/"onmouseover="alert(1)', {})).not.toContain('"onmouseover');
  });

  it('stays fast on crafted input', () => {
    const started = performance.now();
    mailHtml('https://a'.repeat(20_000) + '\n'.repeat(50_000) + '{{'.repeat(20_000), {});
    renderMail({ subject: '{{ '.repeat(20_000), body: '{{a'.repeat(50_000) }, {});
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('M3 retention', () => {
  it('keeps 24 months', () => {
    expect(retentionCutoff(new Date('2026-12-04T00:00:00Z')).toISOString()).toBe('2024-12-04T00:00:00.000Z');
  });
});

describe('BR-HIR-043 which stage email a pipeline change sends', () => {
  const at = (stage: string, exit: string | null = null) => ({ stage, exit });
  it('a later stage or a rejection — never Applied, withdraw, on hold, reopen or no change', () => {
    expect(stageMailKey(at('APPLIED'), at('SCREENING'))).toBe('SCREENING');
    expect(stageMailKey(at('SCREENING'), at('OFFER'))).toBe('OFFER');
    expect(stageMailKey(at('SCREENING'), at('APPLIED'))).toBeNull();
    expect(stageMailKey(at('SCREENING'), at('SCREENING', 'REJECTED'))).toBe('REJECTED');
    expect(stageMailKey(at('SCREENING', 'REJECTED'), at('SCREENING', 'REJECTED'))).toBeNull();
    expect(stageMailKey(at('SCREENING'), at('SCREENING', 'WITHDRAWN'))).toBeNull();
    expect(stageMailKey(at('SCREENING', 'ON_HOLD'), at('SCREENING'))).toBeNull();
    expect(stageMailKey(at('SCREENING', 'ON_HOLD'), at('HR_INTERVIEW'))).toBe('HR_INTERVIEW');
  });

  it('no pipeline change sends Applied or Hired, and their Settings text says they are not sent', () => {
    const stages = ['APPLIED', 'SCREENING', 'TECHNICAL_INTERVIEW', 'HR_INTERVIEW', 'OFFER', 'HIRED'];
    const exits = [null, 'REJECTED', 'WITHDRAWN', 'ON_HOLD'];
    for (const s1 of stages)
      for (const e1 of exits)
        for (const s2 of stages)
          for (const e2 of exits) expect(['APPLIED', 'HIRED']).not.toContain(stageMailKey(at(s1, e1), at(s2, e2)));
    expect(RULE_INFO.APPLIED.when).toMatch(/^Not sent at present/);
    expect(RULE_INFO.HIRED.when).toMatch(/^Not sent at present/);
  });
});

describe('BR-HIR-064 candidate feedback emails', () => {
  const t = (body: string) => ({ subject: 's', body });

  it('masks the feedback link in the stored text and returns it separately', () => {
    const r = renderMail(BUILT_IN_TEMPLATES['tpl-feedback']!, {
      ...sampleValues(),
      'feedback.link': 'https://hrms.example.com/feedback/abc',
    });
    expect(r.body).toContain('[feedback link]');
    expect(r.body).not.toContain('https://hrms.example.com/feedback/abc');
    expect(r.links).toEqual({ '[feedback link]': 'https://hrms.example.com/feedback/abc' });
    expect(r.missing).toEqual([]);
  });

  it('the reminder carries no link of its own', () => {
    expect(BUILT_IN_TEMPLATES['tpl-feedback-reminder']!.body).not.toContain('{{feedback.link}}');
  });

  it('D11: {{feedback.notice}} is never a missing field — left out when the job asks none', () => {
    const r = renderMail(t('Hi.\n\n{{feedback.notice}}'), {});
    expect(r.body).toBe('Hi.\n\n');
    expect(r.missing).toEqual([]);
    expect(renderMail(t('{{feedback.notice}}'), sampleValues()).body).toMatch(/short form/);
  });

  it('warns about the feedback link outside the request email, and its last day outside the feedback emails', () => {
    expect(ruleWarnings('FEEDBACK_REQUESTED', BUILT_IN_TEMPLATES['tpl-feedback']!)).toEqual([]);
    expect(ruleWarnings('FEEDBACK_REMINDER', BUILT_IN_TEMPLATES['tpl-feedback-reminder']!)).toEqual([]);
    expect(ruleWarnings('FEEDBACK_REMINDER', t('{{feedback.link}}'))).toHaveLength(1);
    expect(ruleWarnings('OFFER_SENT', t('{{feedback.linkLastDay}}'))).toHaveLength(1);
    expect(ruleWarnings('INTERVIEW_SCHEDULED', t('{{feedback.notice}}'))).toEqual([]);
  });
});

describe('BR-HIR-071 careers page confirmation (D8)', () => {
  const t = (body: string) => ({ subject: 'Hi', body });

  it('is Automatic or Off only — never a draft for HR', () => {
    expect(modeAllowed('APPLICATION_RECEIVED', 'ASK')).toBe(false);
    expect(modeAllowed('APPLICATION_RECEIVED', 'AUTO')).toBe(true);
    expect(modeAllowed('APPLICATION_RECEIVED', 'OFF')).toBe(true);
    expect(modeAllowed('APPLIED', 'ASK')).toBe(true);
  });

  it('the built-in "Application received" fits; any field it cannot fill is a warning', () => {
    expect(ruleWarnings('APPLICATION_RECEIVED', BUILT_IN_TEMPLATES['tpl-received']!)).toEqual([]);
    expect(ruleWarnings('APPLICATION_RECEIVED', t('{{portal.link}} {{job.department}}'))).toEqual([]);
    expect(ruleWarnings('APPLICATION_RECEIVED', t('{{onboarding.dueDate}}'))).toHaveLength(1);
    expect(ruleWarnings('APPLICATION_RECEIVED', t('{{offer.link}}')).length).toBeGreaterThan(0);
  });
});
