import {
  assertLive,
  boardLabel,
  checkNewPosting,
  checkRemoval,
  needsTakeDown,
  offerRepost,
  postingHistory,
} from './job-posting.js';

const TODAY = '2026-12-14';
const draft = {
  board: 'NAUKRI' as const,
  boardName: '',
  url: ' https://www.naukri.com/job-listings-1 ',
  postedOn: TODAY,
};

describe('BR-HIR-070 job board postings', () => {
  it('recorded on an open job only', () => {
    expect(checkNewPosting(draft, 'OPEN', TODAY)).toEqual({ ...draft, url: 'https://www.naukri.com/job-listings-1' });
    for (const status of ['DRAFT', 'ON_HOLD', 'CLOSED', 'FILLED']) {
      expect(() => checkNewPosting(draft, status, TODAY)).toThrow(
        expect.objectContaining({ code: 'job_posting.job_not_open' }),
      );
    }
  });

  it('a board name only, and always, for OTHER', () => {
    expect(checkNewPosting({ ...draft, boardName: 'ignored' }, 'OPEN', TODAY).boardName).toBe('');
    expect(checkNewPosting({ ...draft, board: 'OTHER', boardName: '  GulfTalent ' }, 'OPEN', TODAY).boardName).toBe(
      'GulfTalent',
    );
    expect(() => checkNewPosting({ ...draft, board: 'OTHER', boardName: ' ' }, 'OPEN', TODAY)).toThrow(
      expect.objectContaining({ code: 'job_posting.board_name' }),
    );
  });

  it('posted today or earlier', () => {
    expect(() => checkNewPosting({ ...draft, postedOn: '2026-12-15' }, 'OPEN', TODAY)).toThrow(
      expect.objectContaining({ code: 'job_posting.posted_in_future' }),
    );
  });

  it('removed on or after the posting day, not in the future; a removed posting is final', () => {
    expect(() => checkRemoval('2026-12-10', '2026-12-01', TODAY)).not.toThrow();
    expect(() => checkRemoval('2026-11-30', '2026-12-01', TODAY)).toThrow(
      expect.objectContaining({ code: 'job_posting.removed_on' }),
    );
    expect(() => checkRemoval('2026-12-15', '2026-12-01', TODAY)).toThrow(
      expect.objectContaining({ code: 'job_posting.removed_on' }),
    );
    expect(() => assertLive({ status: 'REMOVED' })).toThrow(expect.objectContaining({ code: 'job_posting.removed' }));
    expect(() => assertLive({ status: 'LIVE' })).not.toThrow();
  });

  it('D11: a live posting on a job that is not open is a take-down reminder', () => {
    expect(needsTakeDown({ status: 'LIVE' }, 'OPEN')).toBe(false);
    for (const status of ['ON_HOLD', 'CLOSED', 'FILLED']) expect(needsTakeDown({ status: 'LIVE' }, status)).toBe(true);
    expect(needsTakeDown({ status: 'REMOVED' }, 'CLOSED')).toBe(false);
  });

  it('D11: open again → a posting taken down is offered for reposting, unless that board has a live one', () => {
    const down = { status: 'REMOVED', removedReason: 'TAKEN_DOWN', board: 'NAUKRI', boardName: '' };
    expect(offerRepost(down, 'OPEN', [down])).toBe(true);
    expect(offerRepost(down, 'ON_HOLD', [down])).toBe(false);
    expect(offerRepost({ ...down, removedReason: 'MISTAKE' }, 'OPEN', [down])).toBe(false);
    expect(offerRepost(down, 'OPEN', [down, { status: 'LIVE', board: 'NAUKRI', boardName: '' }])).toBe(false);
    const other = { ...down, board: 'OTHER', boardName: 'GulfTalent' };
    expect(offerRepost(other, 'OPEN', [other, { status: 'LIVE', board: 'OTHER', boardName: 'gulftalent' }])).toBe(
      false,
    );
  });

  it('labels and history', () => {
    expect(boardLabel('LINKEDIN', '')).toBe('LinkedIn');
    expect(boardLabel('OTHER', 'GulfTalent')).toBe('GulfTalent');
    expect(postingHistory.recorded('Naukri')).toBe('Posted on Naukri');
    expect(postingHistory.removed('Naukri', 'TAKEN_DOWN')).toBe('Naukri posting taken down');
    expect(postingHistory.removed('Naukri', 'MISTAKE')).toBe('Naukri posting removed (recorded by mistake)');
  });
});
