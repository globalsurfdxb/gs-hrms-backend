import {
  CAREERS_CONSENT_VERSION,
  checkApplication,
  plainText,
  sourceFromSrc,
  type ApplyInput,
} from './careers-apply.js';

const input = (over: Partial<ApplyInput> = {}): ApplyInput => ({
  name: 'Priya Nair',
  email: 'Priya.Nair@Example.com ',
  phone: '+971 50 123 4567',
  currentCity: 'Dubai',
  experienceYears: 4.5,
  noticeDays: 30,
  message: 'Hello',
  consent: true,
  consentVersion: CAREERS_CONSENT_VERSION,
  ...over,
});

describe('BR-HIR-068 applying on the careers page', () => {
  it('cleans what a stranger sends', () => {
    expect(
      checkApplication(
        input({ name: '  Priya \t Nair\u0000 ', currentCity: ' Du\nbai ', message: ' Hi\r\n\r\n\r\n\r\nthere\u0007 ' }),
      ),
    ).toEqual({
      name: 'Priya Nair',
      email: 'priya.nair@example.com',
      phone: '+971 50 123 4567',
      currentCity: 'Du bai',
      experienceYears: 4.5,
      noticeDays: 30,
      message: 'Hi\n\nthere',
    });
  });

  it('needs consent to the current privacy notice', () => {
    expect(() => checkApplication(input({ consent: false }))).toThrow(
      expect.objectContaining({ code: 'careers.consent_required' }),
    );
    expect(() => checkApplication(input({ consentVersion: '2020-01-01' }))).toThrow(
      expect.objectContaining({ code: 'careers.consent_outdated' }),
    );
  });

  it('needs a name and a phone of 7–15 digits', () => {
    expect(() => checkApplication(input({ name: ' A ' }))).toThrow(
      expect.objectContaining({ code: 'careers.invalid_name' }),
    );
    for (const phone of ['12345', '+1 234 567 890 123 456', '050-ABC-1234'])
      expect(() => checkApplication(input({ phone }))).toThrow(
        expect.objectContaining({ code: 'careers.invalid_phone' }),
      );
    expect(checkApplication(input({ phone: '(050) 123-4567' })).phone).toBe('(050) 123-4567');
  });

  it('keeps the message to 1,000 characters of plain text', () => {
    expect(() => checkApplication(input({ message: 'x'.repeat(1001) }))).toThrow(
      expect.objectContaining({ code: 'careers.message_too_long' }),
    );
    expect(plainText('<b>hi</b>')).toBe('<b>hi</b>'); // stored as text, escaped wherever it is shown
  });

  it('D14: ?src= names a known board, anything else is the careers page', () => {
    expect(sourceFromSrc('naukri')).toBe('NAUKRI');
    expect(sourceFromSrc(' LinkedIn ')).toBe('LINKEDIN');
    expect(sourceFromSrc('bayt')).toBe('BAYT');
    expect(sourceFromSrc('indeed')).toBe('INDEED');
    expect(sourceFromSrc('referral')).toBe('CAREERS_PAGE');
    expect(sourceFromSrc(undefined)).toBe('CAREERS_PAGE');
  });
});
