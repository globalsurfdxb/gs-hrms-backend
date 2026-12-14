import { assertCanAccept, assertUndecided, careersNote } from './inbound-application.js';

describe('BR-HIR-069 the careers inbox', () => {
  it('decides an application once', () => {
    expect(() => assertUndecided({ status: 'NEW' })).not.toThrow();
    for (const status of ['ACCEPTED', 'DISCARDED'] as const)
      expect(() => assertUndecided({ status })).toThrow(expect.objectContaining({ code: 'inbound.decided' }));
  });

  it('accepts only with a CV the malware scan passed', () => {
    expect(() => assertCanAccept({ status: 'NEW', scanStatus: 'CLEAN' })).not.toThrow();
    expect(() => assertCanAccept({ status: 'NEW', scanStatus: 'PENDING' })).toThrow(
      expect.objectContaining({ code: 'inbound.cv_pending', status: 409 }),
    );
    expect(() => assertCanAccept({ status: 'NEW', scanStatus: 'INFECTED' })).toThrow(
      expect.objectContaining({ code: 'inbound.cv_infected', status: 409 }),
    );
    expect(() => assertCanAccept({ status: 'DISCARDED', scanStatus: 'CLEAN' })).toThrow(
      expect.objectContaining({ code: 'inbound.decided' }),
    );
  });

  it('keeps the candidate’s message as the first note, marked as theirs', () => {
    expect(careersNote('  Hello\n\nthere ')).toBe('Message sent with the careers page application:\n\nHello\n\nthere');
    expect(careersNote('   ')).toBeNull();
  });
});
