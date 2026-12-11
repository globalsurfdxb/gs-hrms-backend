import type { AppError } from '../../../shared/errors/app-error.js';
import {
  assertCanRemove,
  assertNotRemoved,
  panelAccessCutoff,
  removedEmail,
  retentionCutoff,
} from './candidate-retention.js';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as AppError).code;
  }
  return 'ok';
};

describe('Q10 candidate retention', () => {
  it('is due 12 months after the last activity (same day and time)', () => {
    expect(retentionCutoff(new Date('2026-12-11T03:50:00Z')).toISOString()).toBe('2025-12-11T03:50:00.000Z');
  });

  it('a panelist keeps the view for 30 days after the application ended', () => {
    expect(panelAccessCutoff(new Date('2026-12-31T00:00:00Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('a removed candidate keeps a unique address that is never a real one', () => {
    expect(removedEmail('abc')).toBe('removed-abc@removed.invalid');
  });

  it('HR removes data only when every application ended without a hire', () => {
    const ended = { stage: 'TECHNICAL_INTERVIEW', exit: 'REJECTED' };
    expect(code(() => assertCanRemove({ removedAt: null, applications: [] }))).toBe('ok');
    expect(
      code(() => assertCanRemove({ removedAt: null, applications: [ended, { stage: 'OFFER', exit: 'WITHDRAWN' }] })),
    ).toBe('ok');
    expect(
      code(() => assertCanRemove({ removedAt: null, applications: [ended, { stage: 'HIRED', exit: null }] })),
    ).toBe('candidate.hired');
    expect(code(() => assertCanRemove({ removedAt: null, applications: [{ stage: 'SCREENING', exit: null }] }))).toBe(
      'candidate.in_process',
    );
    expect(
      code(() => assertCanRemove({ removedAt: null, applications: [{ stage: 'SCREENING', exit: 'ON_HOLD' }] })),
    ).toBe('candidate.in_process');
    expect(code(() => assertCanRemove({ removedAt: new Date(), applications: [] }))).toBe('candidate.removed');
  });

  it('nothing changes on a removed candidate', () => {
    expect(code(() => assertNotRemoved(new Date()))).toBe('candidate.removed');
    expect(code(() => assertNotRemoved(null))).toBe('ok');
  });
});
