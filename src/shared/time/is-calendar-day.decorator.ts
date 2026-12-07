import { ValidateBy, type ValidationOptions } from 'class-validator';
import { isCalendarDay } from './calendar-day.js';

/** A real calendar day as "YYYY-MM-DD". The pattern alone (`@Matches`) lets "2026-02-31" through, which Postgres
    stores as 3 March, and "2026-13-01", an invalid Date. `allowEmpty`: "" also passes (a field the form clears). */
export function IsCalendarDay(options: ValidationOptions & { allowEmpty?: boolean } = {}): PropertyDecorator {
  const { allowEmpty = false, ...validation } = options;
  return ValidateBy(
    {
      name: 'isCalendarDay',
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && ((allowEmpty && value === '') || isCalendarDay(value)),
        defaultMessage: () => '$property must be a real date YYYY-MM-DD',
      },
    },
    validation,
  );
}
