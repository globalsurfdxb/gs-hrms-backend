import { AppError } from '../../../shared/errors/app-error.js';
import {
  addDays,
  assertCanCollect,
  assertCanRequestAgain,
  checkDueDate,
  checkReopen,
  checkWaive,
  DOC_CHECKLIST,
  docsCleared,
} from './document.rules.js';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as AppError).code;
  }
  return 'no error';
};

describe('BR-HIR-023 pre-offer checklist', () => {
  it('is fixed per country', () => {
    expect(DOC_CHECKLIST.UAE.filter((s) => s.required).map((s) => s.key)).toEqual([
      'passport',
      'education',
      'experience',
      'payslips',
    ]);
    expect(DOC_CHECKLIST.INDIA.filter((s) => s.required).map((s) => s.key)).toEqual([
      'education',
      'aadhaar',
      'pan',
      'experience',
      'payslips',
    ]);
    expect(DOC_CHECKLIST.INDIA.find((s) => s.key === 'resignation')?.required).toBe(false);
  });
});

describe('BR-HIR-024 requesting documents', () => {
  const ok = { stage: 'HR_INTERVIEW' as const, exit: null, hasOffer: false };

  it('only for an active candidate at HR interview or Offer, before any offer', () => {
    expect(code(() => assertCanCollect(ok))).toBe('no error');
    expect(code(() => assertCanCollect({ ...ok, stage: 'OFFER' }))).toBe('no error');
    expect(code(() => assertCanCollect({ ...ok, stage: 'SCREENING' }))).toBe('documents.wrong_stage');
    expect(code(() => assertCanCollect({ ...ok, exit: 'REJECTED' }))).toBe('documents.application_inactive');
    expect(code(() => assertCanCollect({ ...ok, stage: 'HIRED' }))).toBe('documents.application_inactive');
    expect(code(() => assertCanCollect({ ...ok, hasOffer: true }))).toBe('documents.offer_exists');
  });

  it('asks again only while the request is open', () => {
    for (const s of ['REQUESTED', 'OPENED', 'SUBMITTED', 'NEEDS_CHANGES'] as const) {
      expect(code(() => assertCanRequestAgain(s))).toBe('no error');
    }
    for (const s of ['VERIFIED', 'WAIVED', 'DECLINED'] as const) {
      expect(code(() => assertCanRequestAgain(s))).toBe('documents.not_open');
    }
  });

  it('due date today or later; defaults five days ahead', () => {
    expect(code(() => checkDueDate('2026-12-03', '2026-12-03'))).toBe('no error');
    expect(code(() => checkDueDate('2026-12-02', '2026-12-03'))).toBe('documents.due_in_past');
    expect(addDays('2026-12-30', 5)).toBe('2027-01-04');
  });
});

describe('BR-HIR-025 waive and reopen', () => {
  const app = { stage: 'OFFER' as const, exit: null, hasOffer: false };

  it('waives with a reason, also before any request', () => {
    expect(code(() => checkWaive(null, 'Internal move'))).toBe('no error');
    expect(code(() => checkWaive('SUBMITTED', 'Internal move'))).toBe('no error');
    expect(code(() => checkWaive('REQUESTED', '  '))).toBe('documents.reason_required');
    expect(code(() => checkWaive('VERIFIED', 'x'))).toBe('documents.not_open');
    expect(code(() => checkWaive('WAIVED', 'x'))).toBe('documents.not_open');
    expect(code(() => checkWaive('DECLINED', 'x'))).toBe('documents.not_open');
  });

  it('reopens a waived or declined request, not once an offer exists', () => {
    expect(code(() => checkReopen('WAIVED', app))).toBe('no error');
    expect(code(() => checkReopen('DECLINED', app))).toBe('no error');
    expect(code(() => checkReopen('REQUESTED', app))).toBe('documents.not_reopenable');
    expect(code(() => checkReopen('WAIVED', { ...app, hasOffer: true }))).toBe('documents.offer_exists');
    expect(code(() => checkReopen('WAIVED', { ...app, exit: 'WITHDRAWN' }))).toBe('documents.application_inactive');
  });

  it('BR-HIR-011 gate: verified or waived clears an offer', () => {
    expect(docsCleared('VERIFIED')).toBe(true);
    expect(docsCleared('WAIVED')).toBe(true);
    expect(docsCleared('SUBMITTED')).toBe(false);
    expect(docsCleared(null)).toBe(false);
  });
});
