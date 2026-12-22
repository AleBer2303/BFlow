/**
 * src/platform/datePicker/datePickerUtils.ts
 *
 * Calendar-safe conversions between ISO date strings (`YYYY-MM-DD`) and local `Date` objects
 * for `@react-native-community/datetimepicker` (ADR 0047). Uses local noon (12:00) so DST or
 * timezone offsets never shift the calendar day.
 */

import { defaultPickerIsoDate, isValidIsoDate } from '../../domain';

export function resolvePickerOpeningIsoDate(
  value: string | null,
  initialMonthKey?: string
): string {
  if (value && isValidIsoDate(value)) {
    return value;
  }
  return defaultPickerIsoDate(initialMonthKey);
}

export function isoDateToLocalDate(isoDate: string): Date {
  const safe = isValidIsoDate(isoDate) ? isoDate : defaultPickerIsoDate();
  const year = Number(safe.slice(0, 4));
  const month = Number(safe.slice(5, 7));
  const day = Number(safe.slice(8, 10));
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

export function localDateToIsoDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
