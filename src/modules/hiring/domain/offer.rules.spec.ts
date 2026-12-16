import { AppError } from '../../../shared/errors/app-error.js';
import {
  afterBackOut,
  afterHire,
  assertCanPrepareLetter,
  assertCanRecordResponse,
  assertCanSend,
  assertCanWithdrawAcceptance,
  assertOfferable,
  assertTransition,
  backedOutChange,
  checkOfferInput,
  declineChange,
  fromMinor,
  hireChange,
  isOut,
  isOverBudget,
  offerExpired,
  assertExpiryAhead,
  assertCanExtend,
  missingFields,
  OFFER_STATUSES,
  OFFER_TRANSITIONS,
} from './offer.rules.js';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as AppError).code;
  }
  return 'no error';
};

describe('BR-HIR-011 creating an offer', () => {
  const today = '2026-12-03';
  const input = (patch: Partial<Parameters<typeof checkOfferInput>[0]> = {}) => ({
    lines: [
      { label: 'Basic', amount: '9000' },
      { label: 'Housing', amount: '2500.50' },
    ],
    joiningDate: '2027-01-04',
    expiryDate: '2026-12-10',
    probationMonths: 6,
    ...patch,
  });

  it('only at the Offer stage, in the pipeline, on a job that is not closed or filled', () => {
    expect(code(() => assertOfferable({ stage: 'OFFER', exit: null, jobStatus: 'OPEN' }))).toBe('no error');
    expect(code(() => assertOfferable({ stage: 'OFFER', exit: null, jobStatus: 'ON_HOLD' }))).toBe('no error');
    expect(code(() => assertOfferable({ stage: 'HR_INTERVIEW', exit: null, jobStatus: 'OPEN' }))).toBe(
      'offer.wrong_stage',
    );
    expect(code(() => assertOfferable({ stage: 'OFFER', exit: 'ON_HOLD', jobStatus: 'OPEN' }))).toBe(
      'offer.wrong_stage',
    );
    expect(code(() => assertOfferable({ stage: 'OFFER', exit: null, jobStatus: 'CLOSED' }))).toBe('offer.job_closed');
    expect(code(() => assertOfferable({ stage: 'OFFER', exit: null, jobStatus: 'FILLED' }))).toBe('offer.job_closed');
  });

  it('totals the lines in minor units', () => {
    expect(fromMinor(checkOfferInput(input(), today))).toBe('11500.50');
  });

  it('needs Basic above zero, named lines, joining not in the past and expiry on or before joining', () => {
    const c = (patch: Partial<Parameters<typeof checkOfferInput>[0]>) =>
      code(() => checkOfferInput(input(patch), today));
    expect(c({ lines: [] })).toBe('offer.lines_required');
    expect(
      c({
        lines: [
          { label: 'Basic', amount: '0' },
          { label: 'Housing', amount: '100' },
        ],
      }),
    ).toBe('offer.basic_required');
    expect(c({ lines: [{ label: ' ', amount: '10' }] })).toBe('offer.line_label_required');
    expect(c({ joiningDate: '2026-12-02', expiryDate: '2026-12-01' })).toBe('offer.joining_in_past');
    expect(c({ joiningDate: today, expiryDate: today })).toBe('no error');
    expect(c({ expiryDate: '2027-01-05' })).toBe('offer.expiry_after_joining');
  });

  it('BR-HIR-050: refuses an expiry date already in the past, as the offer could never be sent', () => {
    expect(code(() => checkOfferInput(input({ expiryDate: '2026-12-02' }), today))).toBe('offer.expiry_in_past');
    expect(code(() => checkOfferInput(input({ expiryDate: today }), today))).toBe('no error');
    expect(code(() => checkOfferInput(input({ expiryDate: '2026-12-32' }), today))).toBe('offer.invalid_date');
    expect(code(() => checkOfferInput(input({ joiningDate: '2027-02-30' }), today))).toBe('offer.invalid_date');
  });

  it('Q1: above the maximum budget is a flag, compared without floats', () => {
    expect(isOverBudget(1200001n, '12000')).toBe(true);
    expect(isOverBudget(1200000n, '12000.00')).toBe(false);
  });
});

describe('BR-HIR-027 offer transitions', () => {
  it('follows the life cycle table', () => {
    const allowed = OFFER_STATUSES.flatMap((from) => OFFER_TRANSITIONS[from].map((to) => `${from}>${to}`));
    expect(allowed).toEqual([
      'DRAFT>DRAFT',
      'DRAFT>SENT',
      'SENT>SENT',
      'SENT>DRAFT',
      'SENT>ACCEPTED',
      'SENT>DECLINED',
      'SENT>EXPIRED',
      'ACCEPTED>DECLINED',
      'EXPIRED>DRAFT',
      'EXPIRED>ACCEPTED',
      'EXPIRED>DECLINED',
      'EXPIRED>SENT',
    ]);
    // BR-HIR-050/052: EXPIRED → SENT is the extension; send itself refuses an expired offer.
    expect(code(() => assertCanSend('EXPIRED', '<p>Dear Priya</p>'))).toBe('offer.expiry_passed');
    expect(code(() => assertTransition('DRAFT', 'ACCEPTED'))).toBe('offer.invalid_transition');
    expect(code(() => assertTransition('DECLINED', 'SENT'))).toBe('offer.invalid_transition');
  });
});

describe('BR-HIR-012 letter and send', () => {
  it('prepares the letter only on a draft', () => {
    expect(code(() => assertCanPrepareLetter('DRAFT'))).toBe('no error');
    expect(code(() => assertCanPrepareLetter('SENT'))).toBe('offer.letter_locked');
    expect(code(() => assertCanPrepareLetter('ACCEPTED'))).toBe('offer.letter_locked');
    expect(code(() => assertCanPrepareLetter('EXPIRED'))).toBe('offer.letter_locked');
  });

  it('sends only with a prepared letter that has no unfilled field', () => {
    expect(code(() => assertCanSend('DRAFT', null))).toBe('offer.letter_required');
    expect(code(() => assertCanSend('DRAFT', '<p>Dear {{ candidate.firstName }}</p>'))).toBe('offer.letter_incomplete');
    expect(code(() => assertCanSend('DRAFT', '<p>Dear Priya</p>'))).toBe('no error');
    expect(code(() => assertCanSend('SENT', '<p>Dear Priya</p>'))).toBe('no error');
    expect(code(() => assertCanSend('ACCEPTED', '<p>Dear Priya</p>'))).toBe('offer.invalid_transition');
    expect(missingFields('{{a.b}} {{ a.b }} {{c}}')).toEqual(['a.b', 'c']);
  });
});

describe('BR-HIR-028 HR records the answer', () => {
  it('only while the offer is out', () => {
    expect(code(() => assertCanRecordResponse('SENT', 'ACCEPTED'))).toBe('no error');
    expect(code(() => assertCanRecordResponse('SENT', 'DECLINED'))).toBe('no error');
    expect(code(() => assertCanRecordResponse('DRAFT', 'ACCEPTED'))).toBe('offer.not_sent');
    expect(code(() => assertCanRecordResponse('ACCEPTED', 'DECLINED'))).toBe('offer.not_sent');
  });

  it('also after the offer expired (Q6, BR-HIR-050)', () => {
    expect(code(() => assertCanRecordResponse('EXPIRED', 'ACCEPTED'))).toBe('no error');
    expect(code(() => assertCanRecordResponse('EXPIRED', 'DECLINED'))).toBe('no error');
  });
});

describe('BR-HIR-050 offers expire', () => {
  it('a SENT offer expires the day after its expiry date, in the location', () => {
    expect(offerExpired({ status: 'SENT', expiryDay: '2026-12-10' }, '2026-12-10')).toBe(false);
    expect(offerExpired({ status: 'SENT', expiryDay: '2026-12-10' }, '2026-12-11')).toBe(true);
    for (const status of ['DRAFT', 'ACCEPTED', 'DECLINED', 'EXPIRED'] as const)
      expect(offerExpired({ status, expiryDay: '2026-12-10' }, '2027-01-01')).toBe(false);
  });

  it('an expired offer is still out with the candidate until withdrawn or answered', () => {
    expect(isOut('SENT')).toBe(true);
    expect(isOut('EXPIRED')).toBe(true);
    expect(isOut('DRAFT')).toBe(false);
    expect(isOut('ACCEPTED')).toBe(false);
  });

  it('an offer is never sent once its expiry date has passed in the location', () => {
    expect(() => assertExpiryAhead('2026-12-10', '2026-12-10')).not.toThrow();
    expect(() => assertExpiryAhead('2026-12-10', '2026-12-11')).toThrow(
      expect.objectContaining({ code: 'offer.expiry_passed', status: 409 }),
    );
  });
});

describe('BR-HIR-052 extending an offer', () => {
  const today = '2026-12-12';
  const out = { status: 'EXPIRED' as const, expiryDay: '2026-12-10', joiningDay: '2027-01-04', letterEdited: false };

  it('extends an offer out with the candidate to a later day, on or before joining', () => {
    expect(code(() => assertCanExtend(out, '2026-12-20', today))).toBe('no error');
    expect(code(() => assertCanExtend(out, today, today))).toBe('no error');
    expect(code(() => assertCanExtend({ ...out, status: 'SENT', expiryDay: '2026-12-15' }, '2026-12-16', today))).toBe(
      'no error',
    );
    expect(code(() => assertCanExtend(out, '2027-01-04', today))).toBe('no error');
  });

  it('refuses an offer that is not out, or whose letter HR edited unless HR agreed to replace it', () => {
    for (const status of ['DRAFT', 'ACCEPTED', 'DECLINED'] as const)
      expect(code(() => assertCanExtend({ ...out, status }, '2026-12-20', today, true))).toBe('offer.not_sent');
    expect(code(() => assertCanExtend({ ...out, letterEdited: true }, '2026-12-20', today))).toBe(
      'offer.letter_edited',
    );
    expect(code(() => assertCanExtend({ ...out, letterEdited: true }, '2026-12-20', today, true))).toBe('no error');
  });

  it('refuses a past day, a day not after the current expiry, or after joining', () => {
    expect(code(() => assertCanExtend(out, '2026-12-11', today))).toBe('offer.expiry_in_past');
    expect(code(() => assertCanExtend(out, '2026-12-32', today))).toBe('offer.invalid_date');
    expect(code(() => assertCanExtend({ ...out, status: 'SENT', expiryDay: '2026-12-15' }, '2026-12-15', today))).toBe(
      'offer.expiry_not_later',
    );
    expect(code(() => assertCanExtend(out, '2027-01-05', today))).toBe('offer.expiry_after_joining');
  });
});

describe('BR-HIR-013 accept, decline, withdraw acceptance', () => {
  it('accepting hires the candidate', () => {
    expect(hireChange({ stage: 'OFFER', exit: null }, 'OFF-0007')).toEqual({
      stage: 'HIRED',
      exit: null,
      exitFrom: null,
      exitReason: null,
      exitNote: null,
      history: { from: 'OFFER', to: 'HIRED', note: 'Offer OFF-0007 accepted' },
    });
  });

  it('declining withdraws the application from Offer', () => {
    expect(declineChange({ stage: 'OFFER', exit: null, exitFrom: null })).toMatchObject({
      stage: 'OFFER',
      exit: 'WITHDRAWN',
      exitFrom: 'OFFER',
      exitReason: 'Offer declined',
      history: { from: 'OFFER', to: 'WITHDRAWN' },
    });
  });

  it('withdrawing an acceptance needs a reason and no employee', () => {
    expect(code(() => assertCanWithdrawAcceptance('ACCEPTED', false, 'Took another offer'))).toBe('no error');
    expect(code(() => assertCanWithdrawAcceptance('ACCEPTED', false, ' '))).toBe('offer.reason_required');
    expect(code(() => assertCanWithdrawAcceptance('ACCEPTED', true, 'x'))).toBe('offer.employee_exists');
    expect(code(() => assertCanWithdrawAcceptance('SENT', false, 'x'))).toBe('offer.not_accepted');
    expect(backedOutChange(' Took another offer ', 'OFF-0007')).toMatchObject({
      stage: 'OFFER',
      exit: 'WITHDRAWN',
      exitFrom: 'OFFER',
      exitReason: 'Backed out after accepting',
      exitNote: 'Took another offer',
      history: { from: 'HIRED', to: 'WITHDRAWN', note: 'Backed out after accepting OFF-0007: Took another offer' },
    });
  });

  it('fills positions and frees them again', () => {
    expect(afterHire({ filled: 0, positions: 2, status: 'OPEN' })).toEqual({ filled: 1, positions: 2, status: 'OPEN' });
    expect(afterHire({ filled: 1, positions: 2, status: 'ON_HOLD' })).toEqual({
      filled: 2,
      positions: 2,
      status: 'FILLED',
    });
    expect(afterBackOut({ filled: 2, positions: 2, status: 'FILLED' })).toEqual({
      filled: 1,
      positions: 2,
      status: 'OPEN',
    });
    expect(afterBackOut({ filled: 1, positions: 2, status: 'CLOSED' })).toEqual({
      filled: 0,
      positions: 2,
      status: 'CLOSED',
    });
  });
});
