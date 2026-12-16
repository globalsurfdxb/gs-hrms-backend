import { guard } from './mail-templates.service.js';

/* Optimistic concurrency on email templates and stage rules (BR-HIR-037/038): the client sends the updatedAt it read,
   null for a row never changed (a built-in template or a stage rule still at its default). */
describe('BR-HIR-038 mail guard on the updatedAt read', () => {
  const at = new Date('2026-12-15T10:00:00.000Z');

  it('does not check when the client sends nothing', () => {
    expect(() => guard(at, undefined)).not.toThrow();
    expect(() => guard(null, undefined)).not.toThrow();
  });

  it('lets the first save through when the client read a never-changed row (null)', () => {
    expect(() => guard(null, null)).not.toThrow();
  });

  it('refuses null once someone changed the row', () => {
    expect(() => guard(at, null)).toThrow(expect.objectContaining({ code: 'mail.stale' }));
  });

  it('compares instants', () => {
    expect(() => guard(at, '2026-12-15T14:00:00+04:00')).not.toThrow();
    expect(() => guard(at, '2026-12-15T10:00:00.001Z')).toThrow(expect.objectContaining({ code: 'mail.stale' }));
    expect(() => guard(null, at.toISOString())).toThrow(expect.objectContaining({ code: 'mail.stale' }));
  });
});
