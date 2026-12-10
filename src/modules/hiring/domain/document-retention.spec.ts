import { filesPurgeCutoff, PREOFFER_FILES_RETENTION_DAYS } from './document-retention.js';

describe('Q20 / D9 pre-offer files retention', () => {
  it('is due 90 days after the application ended', () => {
    expect(PREOFFER_FILES_RETENTION_DAYS).toBe(90);
    expect(filesPurgeCutoff(new Date('2026-12-10T00:00:00Z')).toISOString()).toBe('2026-09-11T00:00:00.000Z');
  });
});
