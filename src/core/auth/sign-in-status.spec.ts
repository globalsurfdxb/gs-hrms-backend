import { maySignIn } from './sign-in-status.js';

describe('who may sign in', () => {
  it('active and serving-notice employees may; a joiner before approval and an offboarded employee may not', () => {
    expect(maySignIn('ACTIVE')).toBe(true);
    expect(maySignIn('OFFBOARDING')).toBe(true);
    expect(maySignIn('ONBOARDING')).toBe(false);
    expect(maySignIn('INACTIVE')).toBe(false);
  });
});
