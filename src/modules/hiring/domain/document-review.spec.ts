import type { AppError } from '../../../shared/errors/app-error.js';
import { assertCanReview, assertItemHasFiles, reviewNote, reviewOutcome } from './document-review.js';

const error = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as AppError;
  }
  return null;
};

describe('BR-HIR-024 HR review', () => {
  it('only a SUBMITTED request is reviewed', () => {
    expect(error(() => assertCanReview('SUBMITTED'))).toBeNull();
    for (const s of ['REQUESTED', 'OPENED', 'NEEDS_CHANGES', 'VERIFIED', 'DECLINED', 'WAIVED'] as const) {
      expect(error(() => assertCanReview(s))?.code).toBe('documents.not_submitted');
    }
  });

  it('an item is decided only when it has files (D3: an empty optional item is skipped)', () => {
    expect(error(() => assertItemHasFiles({ label: 'Visa' }, 0))?.code).toBe('documents.item_empty');
    expect(error(() => assertItemHasFiles({ label: 'Visa' }, 1))).toBeNull();
  });

  it('sending back needs a note', () => {
    expect(reviewNote('  Cut off  ')).toBe('Cut off');
    expect(error(() => reviewNote('   '))?.code).toBe('documents.note_required');
  });
});

describe('D1 completing the review', () => {
  const item = (label: string, status: 'PENDING' | 'RECEIVED' | 'VERIFIED' | 'REJECTED', fileCount = 1) => ({
    label,
    status,
    fileCount,
  });

  it('VERIFIED when every item with files and the referral are verified; empty optional items do not count', () => {
    const items = [item('Passport', 'VERIFIED'), item('Visa', 'PENDING', 0)];
    expect(reviewOutcome({ items, referral: 'VERIFIED' })).toBe('VERIFIED');
  });

  it('NEEDS_CHANGES when anything is sent back', () => {
    expect(reviewOutcome({ items: [item('Passport', 'REJECTED')], referral: 'VERIFIED' })).toBe('NEEDS_CHANGES');
    expect(reviewOutcome({ items: [item('Passport', 'VERIFIED')], referral: 'REJECTED' })).toBe('NEEDS_CHANGES');
  });

  it('refuses while something is undecided, naming it', () => {
    const e = error(() => reviewOutcome({ items: [item('Passport', 'RECEIVED')], referral: 'PENDING' }));
    expect(e?.code).toBe('documents.review_incomplete');
    expect(e?.status).toBe(409);
    expect(e?.details).toEqual({ undecided: ['Passport', 'Referral'] });
  });
});
