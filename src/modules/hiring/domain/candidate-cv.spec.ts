import { assertCvNameFollowsFile, CV_TYPES } from './candidate-cv.js';

describe('BR-HIR-053 candidate CV', () => {
  it('takes PDF and DOCX only — no legacy .doc (macros, no malware scan)', () => {
    expect([...CV_TYPES]).toEqual(['.pdf', '.docx']);
  });

  it('refuses renaming a CV that is a file', () => {
    expect(() => assertCvNameFollowsFile(true, true)).toThrow(expect.objectContaining({ code: 'candidate.cv_file' }));
  });

  it('allows the name to be set when there is no file, or left as it is', () => {
    expect(() => assertCvNameFollowsFile(false, true)).not.toThrow();
    expect(() => assertCvNameFollowsFile(true, false)).not.toThrow();
  });
});
