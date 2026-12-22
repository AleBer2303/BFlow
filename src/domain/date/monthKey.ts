/**
 * src/domain/date/monthKey.ts
 *
 * Pure date and MonthKey ("YYYY-MM") utilities.
 * Timezone-aware, deterministic across platforms.
 */

export const DEFAULT_APP_TIMEZONE = 'America/Bogota' as const;
/** @deprecated use DEFAULT_APP_TIMEZONE */
export const BOGOTA_TIMEZONE = DEFAULT_APP_TIMEZONE;

/** Maximum projection horizon in months (100 years). */
export const MAX_HORIZON_MONTHS = 1200;
export const MAX_PROJECTION_MONTHS = MAX_HORIZON_MONTHS;
/** Maximum 4-digit year supported by YYYY-MM monthKeys. */
export const MAX_MONTH_KEY_YEAR = 9999;

const STANDARD_UTC_OFFSET_MS = -5 * 60 * 60 * 1000;
const MONTH_KEY_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isValidMonthKey(value: string): boolean {
  return MONTH_KEY_REGEX.test(value);
}

export function assertValidMonthKey(value: string): string {
  if (!isValidMonthKey(value)) {
    throw new RangeError(`Invalid monthKey "${value}". Expected format "YYYY-MM".`);
  }
  return value;
}

/**
 * Resolves a Date (or timestamp/ISO string) into a "YYYY-MM" monthKey.
 */
export function toAppMonthKey(input: Date | number | string = new Date(), offsetMs = STANDARD_UTC_OFFSET_MS): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError('Invalid Date passed to toAppMonthKey');
  }

  const shifted = new Date(date.getTime() + offsetMs);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

/**
 * Resolves a Date into an ISO date string "YYYY-MM-DD".
 */
export function toAppIsoDate(input: Date | number | string = new Date(), offsetMs = STANDARD_UTC_OFFSET_MS): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError('Invalid Date passed to toAppIsoDate');
  }
  const shifted = new Date(date.getTime() + offsetMs);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Backward-compatible aliases
 */
export const toBogotaMonthKey = toAppMonthKey;
export const toBogotaIsoDate = toAppIsoDate;

/**
 * Returns the next or previous monthKey ("YYYY-MM") handling year boundaries
 * (e.g. "2026-12" + 1 -> "2027-01", "2027-01" - 1 -> "2026-12").
 */
export function addMonthsToMonthKey(monthKey: string, deltaMonths: number): string {
  assertValidMonthKey(monthKey);
  if (!Number.isSafeInteger(deltaMonths)) {
    throw new TypeError('deltaMonths must be a safe integer');
  }
  const [yearStr, monthStr] = monthKey.split('-');
  const year = Number(yearStr);
  const monthIndex = Number(monthStr) - 1;

  const totalMonths = year * 12 + monthIndex + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  if (targetYear < 0 || targetYear > MAX_MONTH_KEY_YEAR) {
    throw new RangeError(
      `Resulting year ${targetYear} is outside supported YYYY-MM bounds (0000..${MAX_MONTH_KEY_YEAR}).`
    );
  }
  const targetMonth = ((totalMonths % 12) + 12) % 12;

  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth + 1).padStart(2, '0')}`;
}

const MONTH_NAMES_ES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
] as const;

/** Three-letter month for chart axes ("Oct"); the readout shows the full label. */
export function formatMonthKeyShortLabelEs(monthKey: string): string {
  assertValidMonthKey(monthKey);
  const monthIdx = Number(monthKey.slice(5, 7)) - 1;
  return (MONTH_NAMES_ES[monthIdx] as string).slice(0, 3);
}

export function formatMonthKeyLabelEs(monthKey: string): string {
  assertValidMonthKey(monthKey);
  const [yearStr, monthStr] = monthKey.split('-');
  const monthIdx = Number(monthStr) - 1;
  return `${MONTH_NAMES_ES[monthIdx]} ${yearStr}`;
}

const ISO_DATE_REGEX = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const MONTH_SHORT_LOWER_ES = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
] as const;

/** True when `value` is a real calendar date in `YYYY-MM-DD` format (rejects e.g. 2026-02-31). */
export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_REGEX.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/** Returns a trimmed valid `YYYY-MM-DD` date, or `undefined` for empty/invalid inputs. */
export function normalizeIsoDate(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return isValidIsoDate(trimmed) ? trimmed : undefined;
}

/** Extracts the calendar day (`1..31`) from a valid `YYYY-MM-DD` string, or `undefined`. */
export function extractDayOfMonthFromIsoDate(
  isoDate: string | null | undefined
): number | undefined {
  const valid = normalizeIsoDate(isoDate);
  if (!valid) return undefined;
  return Number(valid.slice(8, 10));
}

/**
 * Resolves `dayOfMonth` (`1..31`) inside `monthKey` (`YYYY-MM`), clamping to the month's last
 * day for short months (e.g. day 31 in `2026-02` → `2026-02-28`, in `2024-02` → `2024-02-29`).
 */
export function resolveIsoDateInMonth(monthKey: string, dayOfMonth: number): string {
  assertValidMonthKey(monthKey);
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
    throw new RangeError(`Invalid dayOfMonth ${dayOfMonth} (expected integer 1..31)`);
  }
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const clampedDay = Math.min(dayOfMonth, maxDay);
  return `${monthKey}-${String(clampedDay).padStart(2, '0')}`;
}

/** Formats `"2026-10-15"` → `"15 oct 2026"`. Falls back to the raw string if not ISO. */
export function formatIsoDateLabelEs(isoDate: string): string {
  if (!isValidIsoDate(isoDate)) return isoDate;
  const year = isoDate.slice(0, 4);
  const monthIdx = Number(isoDate.slice(5, 7)) - 1;
  const day = Number(isoDate.slice(8, 10));
  return `${day} ${MONTH_SHORT_LOWER_ES[monthIdx] ?? ''} ${year}`.trim();
}

/** Formats `"2026-10-15"` → `"15 oct"`. Falls back to the raw string if not ISO. */
export function formatIsoDateShortEs(isoDate: string): string {
  if (!isValidIsoDate(isoDate)) return isoDate;
  const monthIdx = Number(isoDate.slice(5, 7)) - 1;
  const day = Number(isoDate.slice(8, 10));
  return `${day} ${MONTH_SHORT_LOWER_ES[monthIdx] ?? ''}`.trim();
}

/**
 * Initial date shown when opening a date picker for an empty field: today when browsing the
 * current month, or the first day of `monthKey` when browsing another month.
 */
export function defaultPickerIsoDate(
  monthKey?: string,
  todayIso: string = toAppIsoDate()
): string {
  if (monthKey && isValidMonthKey(monthKey)) {
    return todayIso.slice(0, 7) === monthKey ? todayIso : `${monthKey}-01`;
  }
  return todayIso;
}
