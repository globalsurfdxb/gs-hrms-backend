import type { AppError } from '../../../shared/errors/app-error.js';
import {
  assertCanDecline,
  assertReferralChangeable,
  assertCandidateCanEdit,
  assertItemChangeable,
  assertRoomForFile,
  itemStatusAfterChange,
  linkExpired,
  linkLastDay,
  linkOpen,
  MAX_FILES_PER_ITEM,
  normalisePhone,
  phoneForDraft,
  referralProblems,
  submitProblems,
} from './document-link.js';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as AppError).code;
  }
  return 'ok';
};

const active = { stage: 'OFFER' as const, exit: null, hasOffer: false };
const referral = { name: 'Meera Nair', designation: 'HR Manager', phone: '+971501234567', status: 'PENDING' as const };

describe('Q18 documents link: when it works', () => {
  it('works while the candidate is being asked, for an active application without an offer', () => {
    for (const s of ['REQUESTED', 'OPENED', 'SUBMITTED', 'NEEDS_CHANGES'] as const)
      expect(linkOpen(s, active)).toBe(true);
  });

  it('is dead once verified, waived or declined', () => {
    for (const s of ['VERIFIED', 'WAIVED', 'DECLINED'] as const) expect(linkOpen(s, active)).toBe(false);
  });

  it('is dead when the application ended, was hired or has an offer', () => {
    expect(linkOpen('OPENED', { ...active, exit: 'REJECTED' })).toBe(false);
    expect(linkOpen('OPENED', { ...active, stage: 'HIRED' })).toBe(false);
    expect(linkOpen('OPENED', { ...active, hasOffer: true })).toBe(false);
  });
});

describe('L1 documents link: 14 days from issue', () => {
  // 2026-12-01 21:30 UTC is already 2 December in Dubai (UTC+4) and Kochi (UTC+5:30).
  const issued = new Date('2026-12-01T21:30:00Z');

  it('works through the 14th day after the day it was issued, in the location calendar', () => {
    expect(linkLastDay(issued, '2026-12-05', 'Asia/Dubai')).toBe('2026-12-16');
    expect(linkLastDay(new Date('2026-12-01T10:00:00Z'), '2026-12-05', 'Asia/Dubai')).toBe('2026-12-15');
  });

  it('never stops before the "send by" day', () => {
    expect(linkLastDay(issued, '2026-12-31', 'Asia/Kolkata')).toBe('2026-12-31');
  });

  it('expires when the next day starts in the location', () => {
    // Last day 16 December in Dubai: still open at 23:59 there (19:59 UTC), closed at 00:00 (20:00 UTC).
    expect(linkExpired(issued, '2026-12-05', 'Asia/Dubai', new Date('2026-12-16T19:59:00Z'))).toBe(false);
    expect(linkExpired(issued, '2026-12-05', 'Asia/Dubai', new Date('2026-12-16T20:00:00Z'))).toBe(true);
  });
});

describe('BR-HIR-024 candidate changes', () => {
  it('only before submitting or after something was sent back', () => {
    expect(code(() => assertCandidateCanEdit('REQUESTED'))).toBe('ok');
    expect(code(() => assertCandidateCanEdit('OPENED'))).toBe('ok');
    expect(code(() => assertCandidateCanEdit('NEEDS_CHANGES'))).toBe('ok');
    expect(code(() => assertCandidateCanEdit('SUBMITTED'))).toBe('docs_link.submitted');
  });

  it('never on a verified item, and at most five files per item', () => {
    expect(code(() => assertItemChangeable({ label: 'Passport', status: 'VERIFIED' }))).toBe('docs_link.item_verified');
    expect(code(() => assertItemChangeable({ label: 'Passport', status: 'REJECTED' }))).toBe('ok');
    expect(code(() => assertRoomForFile({ label: 'Payslips' }, MAX_FILES_PER_ITEM - 1))).toBe('ok');
    expect(code(() => assertRoomForFile({ label: 'Payslips' }, MAX_FILES_PER_ITEM))).toBe('docs_link.too_many_files');
  });

  it('an item with files is RECEIVED, without PENDING', () => {
    expect(itemStatusAfterChange(1)).toBe('RECEIVED');
    expect(itemStatusAfterChange(0)).toBe('PENDING');
  });
});

describe('BR-HIR-023 referral phone (one rule)', () => {
  it('removes spaces, dashes, dots and brackets; keeps a leading +', () => {
    expect(normalisePhone('+971 (50) 123-45.67')).toBe('+971501234567');
    expect(phoneForDraft(' 98470 12345 ')).toBe('9847012345');
  });

  it('clears on empty and refuses anything but 7–15 digits', () => {
    expect(phoneForDraft('')).toBeNull();
    expect(phoneForDraft(null)).toBeNull();
    expect(code(() => phoneForDraft('12345'))).toBe('docs_link.phone_invalid');
    expect(code(() => phoneForDraft('1234567890123456'))).toBe('docs_link.phone_invalid');
    expect(code(() => phoneForDraft('+97150abc4567'))).toBe('docs_link.phone_invalid');
  });

  it('needs name, designation and phone', () => {
    expect(referralProblems(referral)).toEqual([]);
    expect(referralProblems({ name: ' ', designation: null, phone: null })).toHaveLength(3);
  });
});

describe('BR-HIR-024 submit', () => {
  const items = [
    { label: 'Passport copy', required: true, status: 'RECEIVED' as const, fileCount: 1 },
    { label: 'Residence visa', required: false, status: 'PENDING' as const, fileCount: 0 },
  ];

  it('passes when willing, required items attached and the referral complete', () => {
    expect(submitProblems({ willing: true, items, referral })).toEqual([]);
  });

  it('lists what is missing, in words', () => {
    const problems = submitProblems({
      willing: false,
      items: [
        { label: 'Passport copy', required: true, status: 'PENDING', fileCount: 0 },
        { label: 'PAN card', required: true, status: 'REJECTED', fileCount: 1 },
      ],
      referral: { ...referral, phone: null },
    });
    expect(problems).toEqual([
      'Confirm that you are willing to share your documents',
      'Passport copy: attach at least one file',
      'PAN card: replace the file the HR team sent back',
      'Referral: give a phone number of 7 to 15 digits',
    ]);
  });
});

describe('BR-HIR-024 the referral after HR review', () => {
  it('a verified referral is locked; a sent-back one must be changed before submitting again', () => {
    expect(code(() => assertReferralChangeable('VERIFIED'))).toBe('docs_link.referral_verified');
    expect(code(() => assertReferralChangeable('REJECTED'))).toBe('ok');
    expect(submitProblems({ willing: true, items: [], referral: { ...referral, status: 'REJECTED' } })).toEqual([
      'Referral: update the referral the HR team sent back',
    ]);
  });
});

describe('BR-HIR-026 decline on the link', () => {
  it('while being asked, also after submitting', () => {
    expect(code(() => assertCanDecline('SUBMITTED'))).toBe('ok');
    expect(code(() => assertCanDecline('VERIFIED'))).toBe('docs_link.closed');
  });
});
