import { validateSync } from 'class-validator';
import { IsCalendarDay } from './is-calendar-day.decorator.js';

class Required {
  @IsCalendarDay()
  day!: unknown;
}

class Clearable {
  @IsCalendarDay({ allowEmpty: true, message: 'must be a real date YYYY-MM-DD' })
  day!: unknown;
}

const errors = (Cls: new () => { day: unknown }, day: unknown) => {
  const o = new Cls();
  o.day = day;
  return validateSync(o).flatMap((e) => Object.values(e.constraints ?? {}));
};

describe('IsCalendarDay', () => {
  it('accepts a real day, a leap day included', () => {
    expect(errors(Required, '2026-12-31')).toEqual([]);
    expect(errors(Required, '2028-02-29')).toEqual([]);
  });

  it('refuses a day that matches the pattern but does not exist, and anything else', () => {
    for (const day of ['2026-02-31', '2026-02-29', '2026-13-01', '2026-00-10', '20-12-2026', '', 20261231, null]) {
      expect(errors(Required, day)).toEqual(['day must be a real date YYYY-MM-DD']);
    }
  });

  it('lets "" through only with allowEmpty, and keeps a custom message', () => {
    expect(errors(Clearable, '')).toEqual([]);
    expect(errors(Clearable, '2026-04-31')).toEqual(['must be a real date YYYY-MM-DD']);
  });
});
