import { docsNotice, type DocsNoticeFacts } from './document-notice.js';

const facts: DocsNoticeFacts = {
  candidate: { id: 'c-1', name: 'Hamza Farouk' },
  job: { code: 'JOB-0001', title: 'Network Engineer' },
  to: { name: 'Aslima Rahman', email: 'aslima@example.com' },
  reasonGiven: true,
};

describe('D5 documents notice to the recruiter', () => {
  it('submitted: who, which job and a link into the HRMS', () => {
    const n = docsNotice('submitted', facts, 'https://hrms.example.com/');
    expect(n.subject).toBe('Documents received: Hamza Farouk, Network Engineer');
    expect(n.body).toContain('Hi Aslima,');
    expect(n.body).toContain('Network Engineer (JOB-0001)');
    expect(n.body).toContain('https://hrms.example.com/hiring/candidates/c-1');
  });

  it('declined: says whether a reason was given, never the reason itself', () => {
    expect(docsNotice('declined', facts, 'https://h').body).toContain('They gave a reason');
    const none = docsNotice('declined', { ...facts, reasonGiven: false }, 'https://h');
    expect(none.subject).toBe('Not proceeding: Hamza Farouk, Network Engineer');
    expect(none.body).toContain('They did not give a reason.');
  });
});
