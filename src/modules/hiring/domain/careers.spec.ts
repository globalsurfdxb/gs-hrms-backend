import { CAREERS_CODE, onCareersPage } from './careers.js';

describe('BR-HIR-067 the careers page', () => {
  const job = { status: 'OPEN', listed: true, closingDate: '2026-12-20' };

  it('shows an open, listed job up to and including its closing date', () => {
    expect(onCareersPage(job, '2026-12-14')).toBe(true);
    expect(onCareersPage(job, '2026-12-20')).toBe(true);
    expect(onCareersPage(job, '2026-12-21')).toBe(false);
  });

  it('never shows an unlisted job, or one that is not open', () => {
    expect(onCareersPage({ ...job, listed: false }, '2026-12-14')).toBe(false);
    for (const status of ['DRAFT', 'ON_HOLD', 'CLOSED', 'FILLED']) {
      expect(onCareersPage({ ...job, status }, '2026-12-14')).toBe(false);
    }
  });

  it('looks up only job codes', () => {
    expect(CAREERS_CODE.test('JOB-0012')).toBe(true);
    for (const code of ['job-0012', 'JOB-12', 'REQ-0001', 'JOB-0012 ', '../JOB-0012']) {
      expect(CAREERS_CODE.test(code)).toBe(false);
    }
  });
});
